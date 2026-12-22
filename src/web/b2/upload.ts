import type { TransferIntent } from '../../shared/dto'
import { titleFromFilename } from '../../shared/text'
import { fileGalleryMs } from '../../shared/filedate'
import { uuid } from '../api'
import type { B2Backend } from './backend'
import { canMakeListeningCopy, makeListeningCopy } from './encode'
import type { BrowserValidation } from './wavblob'

export const PART_BYTES = 8 * 1024 * 1024

/** Persisted per upload so a reload can resume the same multipart upload. */
export interface B2Resume { revId: string; trackId: string; key: string; uploadId: string | null; partHashes: Record<string, string> }

export function newResume(intent: TransferIntent): B2Resume {
  const revId = uuid()
  return { revId, trackId: intent.kind === 'replace' ? intent.trackId : uuid(), key: `originals/${revId}/source.wav`, uploadId: null, partHashes: {} }
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export interface UploadHooks {
  signal: AbortSignal
  progress: (acked: number, inflight: number) => void
  persist: (r: B2Resume) => Promise<void>
  digest: Promise<string | null>
}

/**
 * Upload the original exactly as exported, then record it. "Saved" is only reported after the
 * multipart upload is complete in the bucket and the upload.saved event is written.
 */
export async function uploadOriginal(b: B2Backend, file: File, intent: TransferIntent, v: BrowserValidation, r: B2Resume, h: UploadHooks): Promise<{ trackId: string; revId: string }> {
  const s3 = b.s3!
  if (!r.uploadId) { r.uploadId = await s3.createMultipart(r.key, 'audio/wav'); await h.persist(r) }
  const done = new Map((await s3.listParts(r.key, r.uploadId)).map((p) => [p.partNumber, p]))
  const n = Math.max(1, Math.ceil(file.size / PART_BYTES))
  let acked = 0
  for (let i = 1; i <= n; i++) {
    const start = (i - 1) * PART_BYTES, end = Math.min(file.size, i * PART_BYTES)
    const prior = done.get(i)
    if (prior && prior.size === end - start) { acked += end - start; continue }
    const blob = file.slice(start, end)
    r.partHashes[i] = await sha256Hex(await blob.arrayBuffer())
    await s3.uploadPart(r.key, r.uploadId, i, blob, (loaded) => h.progress(acked, loaded), h.signal)
    acked += end - start
    h.progress(acked, 0)
    await h.persist(r)
  }
  const parts = await s3.listParts(r.key, r.uploadId)
  if (parts.length !== n) throw new Error('Not every part reached storage. Retry to finish the upload.')
  await s3.completeMultipart(r.key, r.uploadId, parts)
  const sha256 = (await h.digest) ?? ''
  const now = Date.now()
  await b.write({
    type: 'upload.saved', trackId: r.trackId, revId: r.revId, sourceName: file.name, bytes: file.size, sha256, format: 'wav',
    sampleRate: v.info.sampleRate, channels: v.info.channels, frames: v.info.frames, durationMs: v.info.durationMs, warnings: v.warnings,
    originalKey: r.key,
    // The list date comes from the file itself (embedded recording date, else when it was exported); "Added" is now.
    newTrack: intent.kind === 'new' ? { title: titleFromFilename(file.name), galleryMs: fileGalleryMs({ origination: v.info.origination, lastModified: file.lastModified, now, zone: 'Europe/Oslo' }).ms, addedMs: now } : null,
    replace: intent.kind === 'replace' ? { baseSeq: intent.baseSeq, patch: intent.patch } : null,
  })
  return { trackId: r.trackId, revId: r.revId }
}

const preparing = new Set<string>()
/** A failed copy gets one more try per browser, which may have a better encoder than the one that failed. */
const RETRIED = 'ag.encode.retried'
function firstRetry(revId: string): boolean {
  try {
    const ids = JSON.parse(localStorage.getItem(RETRIED) ?? '[]') as string[]
    if (ids.includes(revId)) return false
    localStorage.setItem(RETRIED, JSON.stringify([...ids, revId].slice(-200)))
    return true
  } catch { return false }
}
export function isPreparing(revId: string) { return preparing.has(revId) }
export function preparingCount() { return preparing.size }

/** Make and record the listening copy for a revision, from a local file or by fetching the original. */
export async function prepareListening(b: B2Backend, revId: string, local: Blob | null, onProgress?: (f: number) => void): Promise<'ready' | 'unsupported'> {
  const rev = b.state.revs.get(revId)
  if (!rev || rev.listenKey || preparing.has(revId)) return 'ready'
  const info = { channels: rev.channels, sampleRate: rev.sampleRate, frames: rev.frames }
  if (!(await canMakeListeningCopy(info))) {
    if (local) await b.write({ type: 'revision.failed', revId, code: 'no_encoder',
      message: 'This device can’t make listening copies. The original plays meanwhile; open the gallery on your computer to prepare it.' })
    return 'unsupported'
  }
  preparing.add(revId)
  try {
    const source = local ?? await b.s3!.getBlob(rev.originalKey)
    const copy = await makeListeningCopy(source, info, onProgress)
    const key = `listen/${revId}/${uuid()}.m4a`
    await b.s3!.putBlob(key, copy, 'audio/mp4')
    await b.write({ type: 'revision.listen', revId, key, bytes: copy.size, recipe: 'aac-lc-mp4-v1' })
    return 'ready'
  } catch (e) {
    await b.write({ type: 'revision.failed', revId, code: 'encode_failed', message: `The listening copy failed: ${(e as Error).message} The original is safe.` }).catch(() => undefined)
    throw e
  } finally { preparing.delete(revId) }
}

/** On a capable device, finish listening copies another device could not (or left when its page closed). */
export async function resumePendingListening(b: B2Backend): Promise<void> {
  const cutoff = Date.now() - 3 * 60_000
  for (const r of b.state.revs.values()) {
    if (r.listenKey || preparing.has(r.id)) continue
    const stuck = r.phase === 'verified' && r.createdMs < cutoff
    const noEncoder = r.phase === 'preview_failed' && r.error?.code === 'no_encoder'
    const failed = r.phase === 'preview_failed' && r.error?.code === 'encode_failed'
    if (!stuck && !noEncoder && !failed) continue
    if (!(await canMakeListeningCopy(r))) return
    if (failed && !firstRetry(r.id)) continue
    try { await prepareListening(b, r.id, null) } catch { /* recorded as failed */ }
  }
}
