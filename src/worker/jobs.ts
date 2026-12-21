import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { bumpSeq, type DB } from '../server/db.js'
import { Layout, fsyncPath } from '../server/storage.js'
import { getRevision, getTrack, type JobRow } from '../server/repo.js'
import type { PatchFields } from '../shared/dto.js'
import { searchKey } from '../shared/text.js'
import { MediaError } from './wav.js'
import { TransientError, encodeListening, validateWav, verifyListening, hashFile, type Limits, type Recipe } from './pipeline.js'

export const LEASE_MS = 90_000
export const HEARTBEAT_MS = 15_000
export const MAX_ATTEMPTS = 3

export class LeaseLost extends Error { constructor() { super('lease lost') } }

export interface Claimed extends JobRow { lease_id: string }

/** Claim one due job (queued and due, or running with an expired lease) in a short write txn. */
export function claim(db: DB, now = Date.now()): Claimed | null {
  const lease = crypto.randomUUID()
  return db.transaction(() => {
    const row = db.prepare(`UPDATE job SET state='running', lease_id=?, lease_until_ms=?, attempts=attempts+1
      WHERE rev_id = (SELECT rev_id FROM job WHERE (state='queued' AND next_ms<=?) OR (state='running' AND lease_until_ms<?)
                      ORDER BY next_ms, rev_id LIMIT 1)
      RETURNING *`).get(lease, now + LEASE_MS, now, now) as Claimed | undefined
    return row ?? null
  }).immediate()
}

function guarded(db: DB, job: Claimed, fn: () => void): void {
  db.transaction(() => {
    const ok = db.prepare("SELECT 1 FROM job WHERE rev_id=? AND lease_id=? AND state='running'").get(job.rev_id, job.lease_id)
    if (!ok) throw new LeaseLost()
    fn()
  }).immediate()
}

export interface WorkerContext { db: DB; layout: Layout; limits: Limits; log: (msg: string, o?: object) => void }

/** Process one claimed job end to end. Never waits for FFmpeg inside a transaction. */
export async function processJob(ctx: WorkerContext, job: Claimed): Promise<void> {
  const { db, layout } = ctx
  const ac = new AbortController()
  const hb = setInterval(() => {
    const r = db.prepare('UPDATE job SET lease_until_ms=? WHERE rev_id=? AND lease_id=? AND state=\'running\'').run(Date.now() + LEASE_MS, job.rev_id, job.lease_id)
    if (r.changes === 0) ac.abort()
  }, HEARTBEAT_MS)
  const work = layout.workDir(job.lease_id)
  try {
    const rev = getRevision(db, job.rev_id)
    if (!rev) throw new Error('revision missing')
    await fsp.mkdir(work, { recursive: true, mode: 0o700 })
    const input = path.join(work, 'in.wav')
    try { await fsp.link(layout.originalFile(rev.id), input) } catch { await fsp.copyFile(layout.originalFile(rev.id), input) }
    // Defence in depth: re-hash the original before trusting it.
    if ((await hashFile(input)) !== rev.sha256) throw new MediaError('digest_mismatch', 'The stored original does not match its checksum.')

    let info
    try {
      const v = await validateWav(work, ctx.limits, ac.signal)
      info = v.info
      guarded(db, job, () => {
        db.prepare(`UPDATE revision SET phase='verified', sample_rate=?, channels=?, frames=?, duration_ms=?, warnings=? WHERE id=? AND phase IN ('received','verified','encoding')`)
          .run(info!.sampleRate, info!.channels, info!.frames, info!.durationMs, JSON.stringify(v.warnings), rev.id)
        bumpSeq(db)
      })
    } catch (e) {
      if (e instanceof MediaError) {
        guarded(db, job, () => {
          db.prepare("UPDATE revision SET phase='rejected', error_code=?, error_message=? WHERE id=?").run(e.code, e.message, rev.id)
          db.prepare("UPDATE job SET state='failed', error_code=?, lease_id=NULL WHERE rev_id=?").run(e.code, rev.id)
          bumpSeq(db)
        })
        ctx.log('rejected', { rev: rev.id, code: e.code })
        return
      }
      throw e
    }

    guarded(db, job, () => { db.prepare("UPDATE revision SET phase='encoding' WHERE id=?").run(rev.id); bumpSeq(db) })
    const enc = await encodeListening(work, info, ctx.limits, ac.signal)

    // Publish immutable output; never overwrite an existing artifact.
    const dir = layout.listenDir(rev.id)
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    let fileName = `${enc.recipe.key}.m4a`
    let final = layout.listenFile(rev.id, fileName)
    let sha = enc.sha256, bytes = enc.bytes
    await fsp.chmod(enc.file, 0o440)
    await fsyncPath(enc.file)
    try {
      await fsp.link(enc.file, final)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      // A duplicate attempt published already: verify and reuse it, or use a fresh recipe key.
      const reuse = await (async () => {
        try {
          await fsp.link(final, path.join(work, 'existing.m4a'))
          await verifyListening(work, 'existing.m4a', info, enc.recipe.sampleRate, ctx.limits, ac.signal)
          return true
        } catch { return false }
      })()
      if (reuse) { sha = await hashFile(final); bytes = (await fsp.stat(final)).size }
      else {
        fileName = `${enc.recipe.key}-${job.lease_id.slice(0, 8)}.m4a`
        final = layout.listenFile(rev.id, fileName)
        await fsp.link(enc.file, final)
      }
    }
    await fsyncPath(dir)
    const recipe: Recipe = { ...enc.recipe, file: fileName }
    finalize(db, job, { recipe, sha256: sha, bytes })
    ctx.log('ready', { rev: rev.id })
  } catch (e) {
    if (e instanceof LeaseLost || ac.signal.aborted) { ctx.log('lease lost; abandoning attempt', { rev: job.rev_id }); return }
    const transient = e instanceof TransientError
    const code = transient ? e.code : 'internal'
    const message = transient ? e.message : 'Preparing the listening copy failed unexpectedly.'
    ctx.log('attempt failed', { rev: job.rev_id, code, attempts: job.attempts })
    try {
      guarded(db, job, () => {
        if (job.attempts < MAX_ATTEMPTS) {
          const delay = 5_000 * 2 ** (job.attempts - 1)
          db.prepare("UPDATE job SET state='queued', next_ms=?, lease_id=NULL, lease_until_ms=NULL, error_code=? WHERE rev_id=?").run(Date.now() + delay, code, job.rev_id)
          db.prepare("UPDATE revision SET phase=CASE WHEN phase='encoding' THEN 'verified' ELSE phase END WHERE id=?").run(job.rev_id)
        } else {
          db.prepare("UPDATE job SET state='failed', lease_id=NULL, lease_until_ms=NULL, error_code=? WHERE rev_id=?").run(code, job.rev_id)
          // A source that never validated stays unverified; a verified one keeps its downloadable original.
          db.prepare(`UPDATE revision SET phase=CASE WHEN phase='received' THEN 'received' ELSE 'preview_failed' END,
            error_code=?, error_message=? WHERE id=?`).run(code, message, job.rev_id)
        }
        bumpSeq(db)
      })
    } catch (e2) { if (!(e2 instanceof LeaseLost)) throw e2 }
  } finally {
    clearInterval(hb)
    await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Publication rule 3: under BEGIN IMMEDIATE check the lease and the base edit_seq. On match,
 * switch current_rev, apply only the submitted fields, advance edit_seq and changes.seq, finish the job.
 * On a stale edit, keep the candidate as a conflict. A late worker can never overwrite a newer selection.
 */
export function finalize(db: DB, job: Claimed, out: { recipe: Recipe; sha256: string; bytes: number }): 'ready' | 'conflict' {
  let result: 'ready' | 'conflict' = 'ready'
  guarded(db, job, () => {
    const rev = getRevision(db, job.rev_id)!
    const track = getTrack(db, rev.track_id)!
    const now = Date.now()
    db.prepare('UPDATE revision SET preview_bytes=?, preview_sha256=?, recipe=?, error_code=NULL, error_message=NULL WHERE id=?')
      .run(out.bytes, out.sha256, JSON.stringify(out.recipe), rev.id)
    if (track.current_rev === rev.id) {
      db.prepare("UPDATE revision SET phase='ready' WHERE id=?").run(rev.id)
      const already = db.prepare('SELECT 1 FROM publication WHERE rev_id=?').get(rev.id)
      if (!already) db.prepare("INSERT INTO publication(track_id,rev_id,at_ms,reason) VALUES(?,?,?,'initial')").run(track.id, rev.id, now)
    } else if (rev.candidate === 1 && job.expected_seq === track.edit_seq) {
      const patch = job.patch_json ? JSON.parse(job.patch_json) as PatchFields : {}
      db.prepare(`UPDATE track SET current_rev=?, title=coalesce(?,title), title_key=coalesce(?,title_key),
        gallery_ms=coalesce(?,gallery_ms), kind=coalesce(?,kind), edit_seq=edit_seq+1 WHERE id=?`)
        .run(rev.id, patch.title ?? null, patch.title ? searchKey(patch.title) : null, patch.galleryMs ?? null, patch.kind ?? null, track.id)
      db.prepare("UPDATE revision SET phase='ready', candidate=0 WHERE id=?").run(rev.id)
      db.prepare("INSERT INTO publication(track_id,rev_id,at_ms,reason) VALUES(?,?,?,'replace')").run(track.id, rev.id, now)
    } else if (rev.candidate === 1) {
      db.prepare("UPDATE revision SET phase='conflict' WHERE id=?").run(rev.id)
      result = 'conflict'
    } else {
      // Dismissed or superseded while encoding: keep as a restorable version only.
      db.prepare("UPDATE revision SET phase='ready' WHERE id=?").run(rev.id)
    }
    db.prepare("UPDATE job SET state='done', lease_id=NULL, lease_until_ms=NULL, error_code=NULL WHERE rev_id=?").run(rev.id)
    bumpSeq(db)
  })
  return result
}

/** After a restore drill or disk loss: requeue ready revisions whose listening copy is missing. */
export function requeueMissingPreviews(db: DB, layout: Layout): number {
  const rows = db.prepare("SELECT id, recipe FROM revision WHERE phase IN ('ready','conflict') AND recipe IS NOT NULL").all() as { id: string; recipe: string }[]
  let n = 0
  for (const r of rows) {
    const file = (JSON.parse(r.recipe) as { file: string }).file
    if (fs.existsSync(layout.listenFile(r.id, file))) continue
    db.transaction(() => {
      db.prepare("UPDATE revision SET phase='verified', preview_sha256=NULL, preview_bytes=NULL, recipe=NULL WHERE id=?").run(r.id)
      db.prepare("INSERT INTO job(rev_id,state,attempts,next_ms) VALUES(?,'queued',0,?) ON CONFLICT(rev_id) DO UPDATE SET state='queued', attempts=0, next_ms=excluded.next_ms, lease_id=NULL, lease_until_ms=NULL").run(r.id, Date.now())
      bumpSeq(db)
    }).immediate()
    n++
  }
  return n
}
