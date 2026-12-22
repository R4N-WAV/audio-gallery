import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform, type Readable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import type { Config } from './config.js'
import { bumpSeq, type DB } from './db.js'
import { Layout, freeBytes, fsyncPath, publishNoClobber } from './storage.js'
import { KeyedMutex } from './mutex.js'
import { AppError } from '../shared/errors.js'
import type { CreateTransferBody, PatchFields, TransferIntent, TransferStatus, Kind } from '../shared/dto.js'
import { KINDS } from '../shared/dto.js'
import { chunkCount } from '../shared/chunks.js'
import { codePointLength, isSha256Hex, isUuid, searchKey, stripControls, titleFromFilename, validateTitle, SUPPORTED_EXTENSIONS } from '../shared/text.js'
import { parseWav, MediaError } from '../worker/wav.js'
import { getTrack } from './repo.js'
import { fileGalleryMs } from '../shared/filedate.js'
import type { WavInfo } from '../shared/wavparse.js'

interface TransferRow {
  id: string; request_key: string; intent_json: string; expected_bytes: number; offset_bytes: number
  state: TransferStatus['state']; expires_ms: number; result_rev: string | null; filename: string; chunk_bytes: number
  last_modified_ms: number | null; source_digest: string | null; reserved_rev: string; reserved_bytes: number
  created_ms: number; error_code: string | null; error_message: string | null
}

export function validatePatch(raw: unknown, zoneCheck = true): PatchFields {
  if (raw == null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new AppError(400, 'bad_request', 'Invalid edit.')
  const o = raw as Record<string, unknown>
  const out: PatchFields = {}
  for (const k of Object.keys(o)) if (!['title', 'galleryMs', 'kind'].includes(k)) throw new AppError(400, 'bad_request', `Field ${k} cannot be edited.`)
  if (o.title !== undefined) {
    const t = validateTitle(o.title)
    if (!t) throw new AppError(400, 'bad_request', 'Title must be 1–240 characters.')
    out.title = t
  }
  if (o.galleryMs !== undefined) {
    if (typeof o.galleryMs !== 'number' || !Number.isSafeInteger(o.galleryMs) || (zoneCheck && (o.galleryMs < 0 || o.galleryMs > 32503680000000))) {
      throw new AppError(400, 'bad_request', 'Invalid date.')
    }
    out.galleryMs = o.galleryMs
  }
  if (o.kind !== undefined) {
    if (!KINDS.includes(o.kind as Kind)) throw new AppError(400, 'bad_request', 'Invalid type.')
    out.kind = o.kind as Kind
  }
  return out
}

function parseIntent(raw: unknown): TransferIntent {
  if (!raw || typeof raw !== 'object') throw new AppError(400, 'bad_request', 'Missing intent.')
  const o = raw as Record<string, unknown>
  if (o.kind === 'new') return { kind: 'new' }
  if (o.kind === 'replace') {
    if (!isUuid(o.trackId)) throw new AppError(400, 'bad_request', 'Invalid target.')
    if (typeof o.baseSeq !== 'number' || !Number.isSafeInteger(o.baseSeq)) throw new AppError(400, 'bad_request', 'Missing baseSeq.')
    return { kind: 'replace', trackId: o.trackId, baseSeq: o.baseSeq, patch: validatePatch(o.patch) }
  }
  throw new AppError(400, 'bad_request', 'Unknown intent.')
}

function hasSupportedExtension(name: string): boolean {
  const lower = name.toLowerCase()
  return SUPPORTED_EXTENSIONS.some((e) => lower.endsWith(e))
}

export class TransferService {
  readonly mutex = new KeyedMutex()
  private assembling = new Map<string, Promise<void>>()
  private assemblerQueue: Promise<unknown> = Promise.resolve()

  constructor(private db: DB, private cfg: Config, private layout: Layout, private log: { warn: (o: object, m: string) => void; error: (o: object, m: string) => void }) {}

  row(id: string): TransferRow | null {
    return (this.db.prepare('SELECT * FROM transfer WHERE id = ?').get(id) as TransferRow | undefined) ?? null
  }

  status(t: TransferRow): TransferStatus {
    const chunks = this.db.prepare('SELECT idx AS "index", sha256 FROM chunk WHERE transfer_id = ? ORDER BY idx').all(t.id) as { index: number; sha256: string }[]
    let result: TransferStatus['result'] = null
    if (t.result_rev) {
      const trackId = this.db.prepare('SELECT track_id FROM revision WHERE id = ?').pluck().get(t.result_rev) as string
      result = { trackId, revId: t.result_rev }
    }
    return {
      id: t.id, state: t.state, chunkBytes: t.chunk_bytes, offset: t.offset_bytes, expectedBytes: t.expected_bytes,
      expiresMs: t.expires_ms, chunks, result,
      reason: t.error_code ? { code: t.error_code, message: t.error_message ?? '' } : null,
    }
  }

  /** Bytes still needed by in-flight transfers: chunks + assembly overlap + preview + temp encode. */
  private projectedNeed(size: number): number {
    const preview = Math.max(Math.ceil(size / 5), 20e6)
    return size * 2 + preview * 2
  }

  create(body: unknown): { status: TransferStatus; created: boolean } {
    if (!body || typeof body !== 'object') throw new AppError(400, 'bad_request', 'Invalid body.')
    const b = body as Partial<CreateTransferBody>
    if (!isUuid(b.requestKey)) throw new AppError(400, 'bad_request', 'requestKey must be a UUID.')
    if (typeof b.filename !== 'string' || !b.filename.trim() || codePointLength(b.filename) > 1024) throw new AppError(400, 'bad_request', 'Invalid filename.')
    const filename = stripControls(b.filename.split(/[\\/]/).pop() ?? '', false).trim()
    if (!filename) throw new AppError(400, 'bad_request', 'Invalid filename.')
    if (typeof b.size !== 'number' || !Number.isSafeInteger(b.size)) throw new AppError(400, 'bad_request', 'Invalid size.')
    if (b.size === 0) throw new AppError(422, 'invalid_media', 'The file is empty (0 bytes).')
    if (b.size < 0) throw new AppError(400, 'bad_request', 'Invalid size.')
    if (b.size > this.cfg.maxSourceBytes) {
      throw new AppError(413, 'too_large', `This file is ${(b.size / 1024 ** 3).toFixed(2)} GiB; the limit is ${(this.cfg.maxSourceBytes / 1024 ** 3).toFixed(2)} GiB.`)
    }
    if (!hasSupportedExtension(filename)) throw new AppError(415, 'unsupported_media', 'Only WAV files are supported in this version.')
    if (b.sourceDigest !== undefined && !isSha256Hex(b.sourceDigest)) throw new AppError(400, 'bad_request', 'sourceDigest must be lowercase hex SHA-256.')
    const lastModified = typeof b.lastModified === 'number' && Number.isSafeInteger(b.lastModified) ? b.lastModified : null
    const intent = parseIntent(b.intent)
    const intentJson = JSON.stringify({ intent, filename, size: b.size })

    return this.db.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM transfer WHERE request_key = ?').get(b.requestKey) as TransferRow | undefined
      if (existing) {
        if (existing.intent_json !== intentJson) throw new AppError(409, 'key_reused', 'This request key was used for a different upload.')
        return { status: this.status(this.expireIfDue(existing)), created: false }
      }
      if (intent.kind === 'replace') {
        const track = getTrack(this.db, intent.trackId)
        if (!track) throw new AppError(404, 'not_found', 'Track not found.')
        this.assertNoUnfinishedCandidate(intent.trackId)
        if (track.edit_seq !== intent.baseSeq) throw new AppError(409, 'stale_edit', 'This track changed on another device. Review the latest details first.', false, { editSeq: track.edit_seq })
      }
      const need = this.projectedNeed(b.size!)
      const reserved = this.db.prepare("SELECT coalesce(sum(reserved_bytes),0) FROM transfer WHERE state IN ('open','assembling')").pluck().get() as number
      const free = freeBytes(this.cfg.root)
      if (free - reserved - need < this.cfg.minFreeBytes) {
        throw new AppError(507, 'insufficient_storage', 'The gallery server is low on disk space. Existing recordings still play; free space on the server and retry.', true)
      }
      const now = Date.now()
      const id = crypto.randomUUID()
      this.db.prepare(`INSERT INTO transfer(id,request_key,intent_json,expected_bytes,offset_bytes,state,expires_ms,filename,chunk_bytes,
        last_modified_ms,source_digest,reserved_rev,reserved_bytes,created_ms) VALUES(?,?,?,?,0,'open',?,?,?,?,?,?,?,?)`)
        .run(id, b.requestKey, intentJson, b.size, now + this.cfg.transferIdleMs, filename, this.cfg.chunkBytes, lastModified,
          b.sourceDigest ?? null, crypto.randomUUID(), need, now)
      fs.mkdirSync(this.layout.stagingDir(id), { recursive: true, mode: 0o700 })
      return { status: this.status(this.row(id)!), created: true }
    }).immediate()
  }

  assertNoUnfinishedCandidate(trackId: string): void {
    const c = this.db.prepare('SELECT id, phase FROM revision WHERE track_id = ? AND candidate = 1').get(trackId) as { id: string; phase: string } | undefined
    if (c && ['received', 'verified', 'encoding'].includes(c.phase)) {
      throw new AppError(409, 'pending_candidate', 'A replacement for this track is still being prepared.')
    }
  }

  expireIfDue(t: TransferRow): TransferRow {
    if (t.state === 'open' && t.expires_ms < Date.now()) {
      this.db.prepare("UPDATE transfer SET state='expired', reserved_bytes=0 WHERE id=? AND state='open'").run(t.id)
      fs.rmSync(this.layout.stagingDir(t.id), { recursive: true, force: true })
      return this.row(t.id)!
    }
    return t
  }

  get(id: string): TransferStatus {
    if (!isUuid(id)) throw new AppError(404, 'not_found', 'Unknown transfer.')
    const t = this.row(id)
    if (!t) throw new AppError(404, 'not_found', 'Unknown transfer.')
    const cur = this.expireIfDue(t)
    if (cur.state === 'expired') throw new AppError(410, 'expired', 'This unfinished upload expired. Choose the file again.')
    const s = this.status(cur)
    if (cur.state === 'assembling' && !this.assembling.has(id)) s.state = 'assembling'
    return s
  }

  async putChunk(id: string, index: number, headers: Record<string, string | string[] | undefined>, body: Readable): Promise<{ offset: number }> {
    if (!isUuid(id)) throw new AppError(404, 'not_found', 'Unknown transfer.')
    return this.mutex.run(id, async () => {
      const t0 = this.row(id)
      if (!t0) throw new AppError(404, 'not_found', 'Unknown transfer.')
      const t = this.expireIfDue(t0)
      if (t.state === 'expired') throw new AppError(410, 'expired', 'This unfinished upload expired.')
      if (t.state !== 'open') throw new AppError(409, 'conflict', `Upload is ${t.state}.`, false, { offset: t.offset_bytes, state: t.state })
      const C = t.chunk_bytes, B = t.expected_bytes
      const n = chunkCount(B, C)
      if (!Number.isSafeInteger(index) || index < 0 || index >= n) throw new AppError(400, 'bad_request', 'Chunk index out of range.')
      const offsetHeader = Number(headers['x-chunk-offset'])
      const digest = String(headers['x-chunk-sha256'] ?? '').toLowerCase()
      if (!isSha256Hex(digest)) throw new AppError(400, 'bad_request', 'X-Chunk-SHA256 required.')
      if (offsetHeader !== index * C) throw new AppError(400, 'bad_request', 'X-Chunk-Offset does not match the chunk index.')
      const expected = Math.min(C, B - index * C)
      const cl = headers['content-length']
      if (cl !== undefined && Number(cl) !== expected) throw new AppError(400, 'bad_request', `Chunk must be exactly ${expected} bytes.`, false, { offset: t.offset_bytes })

      const committedChunks = t.offset_bytes === B ? n : t.offset_bytes / C
      if (index < committedChunks) {
        // Duplicate: accept only identical bytes.
        const prior = this.db.prepare('SELECT sha256 FROM chunk WHERE transfer_id=? AND idx=?').pluck().get(id, index) as string | undefined
        const got = await hashStream(body, expected)
        if (prior && got.ok && got.sha256 === prior && digest === prior) return { offset: t.offset_bytes }
        throw new AppError(409, 'offset_mismatch', 'This chunk was already received with different content.', false, { offset: t.offset_bytes })
      }
      if (index > committedChunks) {
        body.resume()
        throw new AppError(409, 'offset_mismatch', 'Chunk arrived out of order.', false, { offset: t.offset_bytes })
      }
      if (freeBytes(this.cfg.root) < this.cfg.minFreeBytes + expected) {
        body.resume()
        throw new AppError(507, 'insufficient_storage', 'The gallery server is low on disk space.', true)
      }
      const final = this.layout.chunkFile(id, index)
      const part = `${final}.${crypto.randomUUID()}.part`
      await fsp.mkdir(path.dirname(final), { recursive: true, mode: 0o700 })
      const hasher = crypto.createHash('sha256')
      let count = 0
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          count += chunk.length
          if (count > expected) { cb(new AppError(400, 'bad_request', `Chunk exceeds ${expected} bytes.`)); return }
          hasher.update(chunk); cb(null, chunk)
        },
      })
      try {
        await pipeline(body, counter, fs.createWriteStream(part, { flags: 'wx', mode: 0o600 }))
      } catch (e) {
        await fsp.rm(part, { force: true })
        if (e instanceof AppError) throw e
        throw new AppError(400, 'bad_request', 'The chunk transfer was interrupted.', true, { offset: t.offset_bytes })
      }
      const got = hasher.digest('hex')
      if (count !== expected) { await fsp.rm(part, { force: true }); throw new AppError(400, 'bad_request', `Chunk was ${count} bytes; expected ${expected}.`, true, { offset: t.offset_bytes }) }
      if (got !== digest) { await fsp.rm(part, { force: true }); throw new AppError(409, 'digest_mismatch', 'Chunk checksum mismatch.', true, { offset: t.offset_bytes }) }
      await fsyncPath(part)
      if (!(await publishNoClobber(part, final))) {
        // Disk ahead of DB after a crash: the stale file is unrecorded; replace it atomically.
        await fsp.rename(part, final)
        await fsyncPath(path.dirname(final))
      }
      const offset = t.offset_bytes + expected
      this.db.transaction(() => {
        this.db.prepare('INSERT INTO chunk(transfer_id,idx,bytes,sha256) VALUES(?,?,?,?)').run(id, index, expected, got)
        this.db.prepare('UPDATE transfer SET offset_bytes=?, expires_ms=? WHERE id=?').run(offset, Date.now() + this.cfg.transferIdleMs, id)
      }).immediate()
      return { offset }
    })
  }

  async cancel(id: string): Promise<void> {
    if (!isUuid(id)) throw new AppError(404, 'not_found', 'Unknown transfer.')
    await this.mutex.run(id, async () => {
      const t = this.row(id)
      if (!t) throw new AppError(404, 'not_found', 'Unknown transfer.')
      if (t.state === 'committed') throw new AppError(409, 'conflict', 'This upload already became a saved recording and cannot be cancelled here.')
      if (t.state === 'assembling' || this.assembling.has(id)) throw new AppError(409, 'conflict', 'The upload is being saved and can no longer be cancelled.')
      if (t.state === 'open') this.db.prepare("UPDATE transfer SET state='cancelled', reserved_bytes=0 WHERE id=?").run(id)
      await fsp.rm(this.layout.stagingDir(id), { recursive: true, force: true })
    })
  }

  /** Idempotent finish. Resolves with the status once durable, or 'assembling' after waitMs. */
  async finish(id: string, body: unknown, waitMs = 15_000): Promise<TransferStatus> {
    if (!isUuid(id)) throw new AppError(404, 'not_found', 'Unknown transfer.')
    const digest = body && typeof body === 'object' ? (body as { sha256?: unknown }).sha256 : undefined
    if (digest !== undefined && !isSha256Hex(digest)) throw new AppError(400, 'bad_request', 'sha256 must be lowercase hex.')
    const started = await this.mutex.run(id, async () => {
      const t0 = this.row(id)
      if (!t0) throw new AppError(404, 'not_found', 'Unknown transfer.')
      const t = this.expireIfDue(t0)
      if (t.state === 'committed' || t.state === 'rejected') return { job: null }
      if (t.state === 'expired') throw new AppError(410, 'expired', 'This unfinished upload expired.')
      if (t.state === 'cancelled') throw new AppError(409, 'conflict', 'This upload was cancelled.')
      if (t.offset_bytes !== t.expected_bytes) throw new AppError(409, 'offset_mismatch', 'Not all bytes have arrived yet.', true, { offset: t.offset_bytes })
      if (digest && t.source_digest && digest !== t.source_digest) throw new AppError(409, 'digest_mismatch', 'File checksum differs from the one announced.')
      let job = this.assembling.get(id)
      if (!job) {
        this.db.prepare("UPDATE transfer SET state='assembling', source_digest=coalesce(source_digest, ?) WHERE id=?").run(digest ?? null, id)
        job = this.enqueueAssembly(id)
        this.assembling.set(id, job)
        job.finally(() => this.assembling.delete(id)).catch(() => undefined)
      }
      return { job }
    })
    if (started.job) {
      const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), waitMs).unref())
      const res = await Promise.race([started.job.then(() => 'done' as const), timeout])
      if (res === 'timeout') return { ...this.status(this.row(id)!), state: 'assembling' }
    }
    const t = this.row(id)!
    if (t.state === 'rejected') {
      throw new AppError(422, t.error_code === 'digest_mismatch' ? 'digest_mismatch' : 'invalid_media', t.error_message ?? 'The file could not be used.', false, { reason: t.error_code })
    }
    return this.status(t)
  }

  /** One active assembler at a time. */
  private enqueueAssembly(id: string): Promise<void> {
    const run = this.assemblerQueue.then(() => this.assemble(id))
    this.assemblerQueue = run.catch(() => undefined)
    return run
  }

  private reject(id: string, code: string, message: string): void {
    this.db.prepare("UPDATE transfer SET state='rejected', reserved_bytes=0, error_code=?, error_message=? WHERE id=?").run(code, message, id)
  }

  private async assemble(id: string): Promise<void> {
    const t = this.row(id)!
    const revId = t.reserved_rev
    const { intent } = JSON.parse(t.intent_json) as { intent: TransferIntent }
    const dir = this.layout.originalDir(revId)
    const final = this.layout.originalFile(revId)
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    const n = chunkCount(t.expected_bytes, t.chunk_bytes)
    const receipts = this.db.prepare('SELECT idx, bytes, sha256 FROM chunk WHERE transfer_id=? ORDER BY idx').all(id) as { idx: number; bytes: number; sha256: string }[]
    if (receipts.length !== n || receipts.some((r, i) => r.idx !== i)) {
      this.db.prepare("UPDATE transfer SET state='open' WHERE id=?").run(id)
      throw new AppError(409, 'offset_mismatch', 'Chunk receipts are incomplete.', true)
    }
    if (freeBytes(this.cfg.root) < this.cfg.minFreeBytes + t.expected_bytes) {
      this.db.prepare("UPDATE transfer SET state='open' WHERE id=?").run(id)
      throw new AppError(507, 'insufficient_storage', 'The gallery server is low on disk space.', true)
    }

    let sha256: string
    let info: WavInfo | null = null
    let existing = false
    try { await fsp.lstat(final); existing = true } catch { /* not yet published */ }
    if (existing) {
      // Restart after publication but before commit: verify before reuse.
      sha256 = await hashFile(final)
      const expected = await this.concatDigest(id, receipts).catch(() => null)
      if (expected !== null && expected !== sha256) {
        await fsp.rename(final, path.join(this.layout.orphansDir, `${revId}-${Date.now()}.wav`))
        existing = false
      }
    }
    if (!existing) {
      const tmp = path.join(dir, `.source.${crypto.randomUUID()}.tmp`)
      const hasher = crypto.createHash('sha256')
      const out = await fsp.open(tmp, 'wx', 0o600)
      try {
        for (const r of receipts) {
          const data = await fsp.readFile(this.layout.chunkFile(id, r.idx))
          const h = crypto.createHash('sha256').update(data).digest('hex')
          if (data.length !== r.bytes || h !== r.sha256) {
            throw new AppError(500, 'internal', 'A stored chunk failed verification.', true)
          }
          hasher.update(data)
          let off = 0
          while (off < data.length) off += (await out.write(data, off, data.length - off)).bytesWritten
        }
        await out.sync()
      } catch (e) {
        await out.close(); await fsp.rm(tmp, { force: true })
        this.db.prepare("UPDATE transfer SET state='open' WHERE id=?").run(id)
        throw e
      }
      await out.close()
      sha256 = hasher.digest('hex')
      const announced = this.row(id)!.source_digest
      if (announced && announced !== sha256) {
        await fsp.rm(tmp, { force: true })
        this.reject(id, 'digest_mismatch', 'The received file does not match the file on your computer. Upload it again.')
        await fsp.rm(this.layout.stagingDir(id), { recursive: true, force: true })
        return
      }
      try {
        info = await parseWav(tmp, { maxDurationSeconds: this.cfg.maxDurationSeconds })
      } catch (e) {
        await fsp.rm(tmp, { force: true })
        if (e instanceof MediaError) {
          this.reject(id, e.code, e.message)
          await fsp.rm(this.layout.stagingDir(id), { recursive: true, force: true })
          return
        }
        throw e
      }
      await fsp.chmod(tmp, 0o440)
      if (!(await publishNoClobber(tmp, final))) {
        await fsp.rm(tmp, { force: true })
        throw new AppError(500, 'internal', 'Unexpected existing original.', true)
      }
      await fsyncPath(path.dirname(dir))
    } else {
      sha256 = await hashFile(final)
      const parsed = await parseWav(final, { maxDurationSeconds: this.cfg.maxDurationSeconds }).catch((e: unknown) => e as Error)
      if (parsed instanceof MediaError) { this.reject(id, parsed.code, parsed.message); return }
      if (parsed instanceof Error) throw parsed
      info = parsed
    }

    const now = Date.now()
    const name = t.filename
    try {
      this.db.transaction(() => {
        const cur = this.row(id)!
        if (cur.state !== 'assembling') throw new AppError(409, 'conflict', 'Transfer state changed.')
        let trackId: string
        if (intent.kind === 'new') {
          trackId = crypto.randomUUID()
          const title = titleFromFilename(name)
          const galleryMs = fileGalleryMs({ origination: info?.origination ?? null, lastModified: t.last_modified_ms, now, zone: this.cfg.libraryZone }).ms
          this.db.prepare('INSERT INTO track(id,title,title_key,kind,gallery_ms,added_ms,current_rev,edit_seq) VALUES(?,?,?,\'unclassified\',?,?,?,1)')
            .run(trackId, title, searchKey(title), galleryMs, now, revId)
        } else {
          trackId = intent.trackId
          if (!getTrack(this.db, trackId)) throw new AppError(404, 'not_found', 'Track not found.')
          this.assertNoUnfinishedCandidate(trackId)
          // A previous failed/conflicting candidate is superseded by this newer one.
          this.db.prepare("UPDATE job SET state='dismissed' WHERE rev_id IN (SELECT id FROM revision WHERE track_id=? AND candidate=1)").run(trackId)
          this.db.prepare("UPDATE revision SET candidate=0, phase=CASE WHEN phase='conflict' THEN 'ready' ELSE phase END WHERE track_id=? AND candidate=1").run(trackId)
        }
        this.db.prepare(`INSERT INTO revision(id,track_id,source_name,format,bytes,sha256,created_ms,phase,candidate)
          VALUES(?,?,?,'wav',?,?,?,'received',?)`).run(revId, trackId, name, t.expected_bytes, sha256, now, intent.kind === 'replace' ? 1 : 0)
        this.db.prepare(`INSERT INTO job(rev_id,state,attempts,next_ms,expected_seq,patch_json) VALUES(?,'queued',0,?,?,?)`)
          .run(revId, now, intent.kind === 'replace' ? intent.baseSeq : null, intent.kind === 'replace' ? JSON.stringify(intent.patch) : null)
        this.db.prepare("UPDATE transfer SET state='committed', result_rev=?, reserved_bytes=0 WHERE id=?").run(revId, id)
        this.db.prepare('DELETE FROM chunk WHERE transfer_id=?').run(id)
        bumpSeq(this.db)
      }).immediate()
    } catch (e) {
      if (e instanceof AppError && e.code === 'pending_candidate') {
        this.reject(id, 'pending_candidate', e.message)
        await fsp.rename(final, path.join(this.layout.orphansDir, `${revId}.wav`)).catch(() => undefined)
        return
      }
      this.db.prepare("UPDATE transfer SET state='open' WHERE id=? AND state='assembling'").run(id)
      throw e
    }
    await fsp.rm(this.layout.stagingDir(id), { recursive: true, force: true })
  }

  private async concatDigest(id: string, receipts: { idx: number }[]): Promise<string> {
    const h = crypto.createHash('sha256')
    for (const r of receipts) h.update(await fsp.readFile(this.layout.chunkFile(id, r.idx)))
    return h.digest('hex')
  }

  /** Startup reconciliation: crashed assemblies return to open; stale partials are removed. */
  reconcile(): void {
    this.db.prepare("UPDATE transfer SET state='open' WHERE state='assembling'").run()
    const now = Date.now()
    const stale = this.db.prepare("SELECT id FROM transfer WHERE state='open' AND expires_ms < ?").pluck().all(now) as string[]
    for (const id of stale) this.expireIfDue(this.row(id)!)
    const stagingRoot = path.join(this.cfg.root, 'staging')
    for (const name of fs.existsSync(stagingRoot) ? fs.readdirSync(stagingRoot) : []) {
      const t = isUuid(name) ? this.row(name) : null
      const dir = path.join(stagingRoot, name)
      if (!t || t.state !== 'open') { fs.rmSync(dir, { recursive: true, force: true }); continue }
      const recorded = new Set((this.db.prepare('SELECT idx FROM chunk WHERE transfer_id=?').pluck().all(name) as number[]).map(String))
      for (const f of fs.readdirSync(dir)) {
        const m = /^(\d+)\.chunk$/.exec(f)
        if (!m || !recorded.has(m[1]!)) fs.rmSync(path.join(dir, f), { force: true })
      }
    }
  }
}

async function hashStream(body: Readable, max: number): Promise<{ ok: boolean; sha256: string }> {
  const h = crypto.createHash('sha256')
  let n = 0, ok = true
  for await (const c of body) { n += (c as Buffer).length; if (n > max) ok = false; else h.update(c as Buffer) }
  return { ok: ok && n === max, sha256: h.digest('hex') }
}

export async function hashFile(p: string): Promise<string> {
  const h = crypto.createHash('sha256')
  await pipeline(fs.createReadStream(p), h)
  return h.digest('hex')
}

export function registerTransferRoutes(app: FastifyInstance, svc: TransferService, cfg: Config): void {
  app.addContentTypeParser('application/octet-stream', { bodyLimit: cfg.chunkBytes }, (_req, payload, done) => done(null, payload))

  app.post('/api/transfers', { bodyLimit: 16 * 1024 }, async (req, reply) => {
    const { status, created } = svc.create(req.body)
    reply.code(created ? 201 : 200)
    return status
  })
  app.get<{ Params: { id: string } }>('/api/transfers/:id', async (req) => svc.get(req.params.id))
  app.put<{ Params: { id: string; index: string } }>('/api/transfers/:id/chunks/:index', { bodyLimit: cfg.chunkBytes }, async (req) => {
    if (!/^\d{1,9}$/.test(req.params.index)) throw new AppError(400, 'bad_request', 'Invalid chunk index.')
    const ct = req.headers['content-type']
    if (ct !== 'application/octet-stream') throw new AppError(415, 'bad_request', 'Chunks must be application/octet-stream.')
    return svc.putChunk(req.params.id, Number(req.params.index), req.headers, req.body as Readable)
  })
  app.post<{ Params: { id: string } }>('/api/transfers/:id/finish', { bodyLimit: 1024 }, async (req, reply) => {
    const s = await svc.finish(req.params.id, req.body ?? {})
    reply.code(202)
    return s
  })
  app.delete<{ Params: { id: string } }>('/api/transfers/:id', async (_req, reply) => {
    await svc.cancel(_req.params.id)
    reply.code(204)
  })
}
