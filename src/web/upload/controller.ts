import { useSyncExternalStore } from 'react'
import { del, entries, set as idbSet } from 'idb-keyval'
import type { CreateTransferBody, PatchFields, TransferIntent, TransferStatus } from '../../shared/dto'
import { chunkBounds, chunkCount, retryDelayMs } from '../../shared/chunks'
import { SUPPORTED_EXTENSIONS } from '../../shared/text'
import { api, ApiError, NetworkError, WRITE_HEADERS, uuid } from '../api'
import { refresh } from '../store'
import { backend } from '../backend'
import type { B2Backend } from '../b2/backend'
import { newResume, prepareListening, uploadOriginal, PART_BYTES, type B2Resume } from '../b2/upload'
import { MediaError, validateWavBlob } from '../b2/wavblob'
import { StorageError } from '../b2/s3'

export type UploadPhase =
  | 'queued' | 'checking' | 'sending' | 'retrying' | 'paused' | 'finishing' | 'saved' | 'preparing' | 'failed' | 'rejected' | 'needs-file' | 'cancelled'

export interface UploadItem {
  localId: string
  name: string
  size: number
  intent: TransferIntent
  phase: UploadPhase
  acked: number
  inflight: number
  message: string | null
  transferId: string | null
  trackId: string | null
  revId: string | null
  attempts: number
  file: File | null
}

interface Persisted { requestKey: string; transferId: string | null; name: string; size: number; lastModified: number; intent: TransferIntent; b2?: B2Resume }

const MAX_ACTIVE = 2
const MAX_AUTO_RETRIES = 5

let items: UploadItem[] = []
const listeners = new Set<() => void>()
const requestKeys = new Map<string, string>()
const digests = new Map<string, Promise<string | null>>()
const aborters = new Map<string, AbortController>()
const b2State = new Map<string, B2Resume>()
function emit() { items = [...items]; listeners.forEach((l) => l()) }
function patch(id: string, p: Partial<UploadItem>) { items = items.map((i) => (i.localId === id ? { ...i, ...p } : i)); listeners.forEach((l) => l()) }
const get = (id: string) => items.find((i) => i.localId === id)

let announce: (msg: string) => void = () => undefined
export function setAnnouncer(fn: (msg: string) => void) { announce = fn }

export function isSupportedName(name: string) { const l = name.toLowerCase(); return SUPPORTED_EXTENSIONS.some((e) => l.endsWith(e)) }

/** Before durable receipt, closing the page would lose bytes. */
export function hasUnsaved(): boolean { return items.some((i) => ['queued', 'checking', 'sending', 'retrying', 'finishing'].includes(i.phase)) }
/** Local work that should finish before closing (originals are already safe). */
export function hasLocalWork(): boolean { return items.some((i) => i.phase === 'preparing') }
export function isBusy(): boolean { return items.some((i) => i.phase !== 'failed' && i.phase !== 'rejected' && i.phase !== 'cancelled' && i.phase !== 'needs-file' && i.phase !== 'paused') }

function startDigest(localId: string, file: File) {
  digests.set(localId, new Promise((resolve) => {
    let w: Worker
    try { w = new Worker(new URL('./hash.worker.ts', import.meta.url), { type: 'module' }) } catch { resolve(null); return }
    w.onmessage = (e: MessageEvent<{ digest?: string; error?: string }>) => {
      if (e.data.digest) { resolve(e.data.digest); w.terminate() }
      if (e.data.error) { resolve(null); w.terminate() }
    }
    w.onerror = () => { resolve(null); w.terminate() }
    w.postMessage({ file })
  }))
}

export function addFiles(files: File[], intent: TransferIntent = { kind: 'new' }): string[] {
  const ids: string[] = []
  for (const file of files) {
    const localId = uuid()
    ids.push(localId)
    const base: UploadItem = { localId, name: file.name, size: file.size, intent, phase: 'queued', acked: 0, inflight: 0, message: null,
      transferId: null, trackId: null, revId: null, attempts: 0, file }
    if (!isSupportedName(file.name)) { items.push({ ...base, phase: 'rejected', message: 'Only WAV files are supported in this version.', file: null }); continue }
    if (file.size === 0) { items.push({ ...base, phase: 'rejected', message: 'The file is empty (0 bytes).', file: null }); continue }
    items.push(base)
    requestKeys.set(localId, uuid())
    startDigest(localId, file)
  }
  emit()
  pump()
  return ids
}

function pump() {
  const active = items.filter((i) => ['checking', 'sending', 'finishing', 'retrying'].includes(i.phase)).length
  const next = items.filter((i) => i.phase === 'queued').slice(0, Math.max(0, MAX_ACTIVE - active))
  for (const it of next) void run(it.localId)
}

function xhrPut(url: string, body: Blob, headers: Record<string, string>, onProgress: (n: number) => void, signal: AbortSignal): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('PUT', url)
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v)
    x.upload.onprogress = (e) => onProgress(e.loaded)
    x.onload = () => resolve({ status: x.status, text: x.responseText })
    x.onerror = () => reject(new NetworkError())
    x.ontimeout = () => reject(new NetworkError())
    x.onabort = () => reject(new DOMException('aborted', 'AbortError'))
    signal.addEventListener('abort', () => x.abort(), { once: true })
    x.timeout = 120_000
    x.send(body)
  })
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', buf)
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function persistKey(localId: string) { return `upload:${localId}` }

async function persist(it: UploadItem) {
  if (!it.file) return
  const rec: Persisted = { requestKey: requestKeys.get(it.localId)!, transferId: it.transferId, name: it.name, size: it.size, lastModified: it.file.lastModified, intent: it.intent, b2: b2State.get(it.localId) }
  try { await idbSet(persistKey(it.localId), rec) } catch { /* private mode: no recovery */ }
}

function retryable(e: unknown): boolean {
  if (e instanceof NetworkError) return true
  if (e instanceof ApiError) return e.status === 408 || e.status === 429 || e.status >= 500 || (e.status === 409 && e.code === 'offset_mismatch') || e.code === 'digest_mismatch' && e.status === 409
  return false
}

async function run(localId: string) {
  if (backend().kind === 'b2') return runB2(localId)
  const it0 = get(localId)
  if (!it0?.file) return
  const file = it0.file
  const ac = new AbortController()
  aborters.set(localId, ac)
  patch(localId, { phase: 'sending', message: null })
  try {
    let st: TransferStatus
    if (!it0.transferId) {
      const body: CreateTransferBody = { requestKey: requestKeys.get(localId)!, filename: file.name, size: file.size, lastModified: file.lastModified, intent: it0.intent }
      st = await api<TransferStatus>('/api/transfers', { json: body })
      patch(localId, { transferId: st.id })
      await persist(get(localId)!)
    } else {
      st = await api<TransferStatus>(`/api/transfers/${it0.transferId}`)
    }
    const C = st.chunkBytes
    const n = chunkCount(file.size, C)
    let offset = st.offset
    patch(localId, { acked: offset })
    while (offset < file.size && st.state === 'open') {
      const index = offset / C
      const { start, end } = chunkBounds(index, file.size, C)
      const blob = file.slice(start, end)
      const digest = await sha256Hex(await blob.arrayBuffer())
      const res = await xhrPut(`/api/transfers/${st.id}/chunks/${index}`, blob, {
        ...WRITE_HEADERS, 'Content-Type': 'application/octet-stream', 'X-Chunk-Offset': String(start), 'X-Chunk-SHA256': digest,
      }, (loaded) => patch(localId, { inflight: Math.min(loaded, end - start) }), ac.signal)
      let parsed: Record<string, unknown> = {}
      try { parsed = JSON.parse(res.text) } catch { /* empty */ }
      if (res.status !== 200) {
        if (typeof parsed.offset === 'number') offset = parsed.offset
        throw new ApiError(res.status, { code: String(parsed.code ?? 'internal'), message: String(parsed.message ?? `Upload answered ${res.status}.`), retryable: Boolean(parsed.retryable), requestId: '', ...parsed })
      }
      offset = (parsed as { offset: number }).offset
      patch(localId, { acked: offset, inflight: 0, attempts: 0 })
      void n
    }
    patch(localId, { phase: 'finishing', inflight: 0 })
    const digest = await digests.get(localId)
    let fin = await api<TransferStatus>(`/api/transfers/${st.id}/finish`, { json: digest ? { sha256: digest } : {} })
    while (fin.state === 'assembling') {
      await new Promise((r) => setTimeout(r, 1500))
      fin = await api<TransferStatus>(`/api/transfers/${st.id}`)
    }
    if (fin.state !== 'committed' || !fin.result) throw new Error(fin.reason?.message ?? 'The upload did not complete.')
    patch(localId, { phase: 'saved', trackId: fin.result.trackId, revId: fin.result.revId, file: null })
    await del(persistKey(localId)).catch(() => undefined)
    void refresh()
    const saved = items.filter((i) => i.phase === 'saved').length
    if (!hasUnsaved()) announce(`${saved} of ${items.filter((i) => i.phase !== 'cancelled').length} saved on the server.`)
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
    const it = get(localId)!
    if (e instanceof ApiError && (e.code === 'invalid_media' || e.code === 'unsupported_media' || e.code === 'too_large' || e.code === 'digest_mismatch' && e.status === 422)) {
      patch(localId, { phase: 'rejected', message: e.message, inflight: 0, file: null })
      await del(persistKey(localId)).catch(() => undefined)
      announce(`${it.name} was not added: ${e.message}`)
    } else if (e instanceof ApiError && e.status === 410) {
      patch(localId, { phase: 'failed', transferId: null, message: 'The unfinished upload expired. Retry to start again.', inflight: 0 })
      requestKeys.set(localId, uuid())
    } else if (retryable(e) && it.attempts < MAX_AUTO_RETRIES) {
      const attempts = it.attempts + 1
      const ra = e instanceof ApiError && typeof e.body.retryAfter === 'number' ? e.body.retryAfter * 1000 : 0
      patch(localId, { phase: 'retrying', attempts, inflight: 0, message: e instanceof NetworkError ? 'Connection lost. Retrying…' : `${(e as Error).message} Retrying…` })
      setTimeout(() => { if (get(localId)?.phase === 'retrying') { patch(localId, { phase: 'queued' }); pump() } }, Math.max(ra, retryDelayMs(attempts)))
    } else if (retryable(e)) {
      patch(localId, { phase: 'paused', inflight: 0, message: 'Paused after several failed attempts. Resume when the connection is back.' })
    } else {
      patch(localId, { phase: 'failed', inflight: 0, message: (e as Error).message })
    }
  } finally {
    aborters.delete(localId)
    pump()
  }
}

/** Serverless path: validate locally, upload to the owner's bucket, then make the listening copy here. */
async function runB2(localId: string) {
  const it0 = get(localId)
  if (!it0?.file) return
  const file = it0.file
  const b = backend() as B2Backend
  const ac = new AbortController()
  aborters.set(localId, ac)
  try {
    patch(localId, { phase: 'checking', message: null })
    const v = await validateWavBlob(file)
    patch(localId, { phase: 'sending' })
    let r = b2State.get(localId)
    if (!r) { r = newResume(it0.intent); b2State.set(localId, r); await persist(get(localId)!) }
    const ids = await uploadOriginal(b, file, it0.intent, v, r, {
      signal: ac.signal, digest: digests.get(localId) ?? Promise.resolve(null),
      progress: (acked, inflight) => patch(localId, { acked, inflight, attempts: 0 }),
      persist: async (x) => { b2State.set(localId, x); await persist(get(localId)!) },
    })
    patch(localId, { phase: 'preparing', trackId: ids.trackId, revId: ids.revId, acked: file.size, inflight: 0, message: null })
    await del(persistKey(localId)).catch(() => undefined)
    void refresh()
    try {
      const outcome = await prepareListening(b, ids.revId, file)
      patch(localId, { phase: 'saved', file: null, message: outcome === 'unsupported' ? 'Saved. This browser can’t make listening copies; the original plays meanwhile.' : null })
    } catch (e) {
      patch(localId, { phase: 'saved', file: null, message: `Saved. Listening copy failed: ${(e as Error).message}` })
    }
    void refresh()
    const saved = items.filter((i) => i.phase === 'saved').length
    if (!hasUnsaved() && !hasLocalWork()) announce(`${saved} of ${items.filter((i) => i.phase !== 'cancelled').length} saved to your storage.`)
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
    const it = get(localId)!
    if (e instanceof MediaError) {
      patch(localId, { phase: 'rejected', message: e.message, inflight: 0, file: null })
      announce(`${it.name} was not added: ${e.message}`)
    } else if (e instanceof StorageError && (e.status === 401 || e.status === 403 || e.status === 404)) {
      patch(localId, { phase: 'failed', inflight: 0, message: e.message })
    } else if (it.attempts < MAX_AUTO_RETRIES) {
      const attempts = it.attempts + 1
      patch(localId, { phase: 'retrying', attempts, inflight: 0, message: e instanceof StorageError && e.status === 0 ? 'Connection lost. Retrying…' : `${(e as Error).message} Retrying…` })
      setTimeout(() => { if (get(localId)?.phase === 'retrying') { patch(localId, { phase: 'queued' }); pump() } }, retryDelayMs(attempts))
    } else {
      patch(localId, { phase: 'paused', inflight: 0, message: 'Paused after several failed attempts. Resume when the connection is back.' })
    }
  } finally {
    aborters.delete(localId)
    pump()
  }
}

export function resume(localId: string) { const it = get(localId); if (it?.file) { patch(localId, { phase: 'queued', attempts: 0, message: null }); pump() } }

export async function cancel(localId: string) {
  const it = get(localId)
  if (!it) return
  aborters.get(localId)?.abort()
  const r = b2State.get(localId)
  if (backend().kind === 'b2' && r?.uploadId && !['saved', 'preparing'].includes(it.phase)) {
    await (backend() as B2Backend).s3?.abortMultipart(r.key, r.uploadId).catch(() => undefined)
  }
  if (backend().kind === 'server' && it.transferId && it.phase !== 'saved') {
    try { await api(`/api/transfers/${it.transferId}`, { method: 'DELETE' }) } catch (e) {
      if (e instanceof ApiError && e.status === 409) { patch(localId, { message: 'Already being saved; it will appear in the list.' }); return }
    }
  }
  await del(persistKey(localId)).catch(() => undefined)
  patch(localId, { phase: 'cancelled', file: null, inflight: 0 })
}

export function dismiss(localId: string) { items = items.filter((i) => i.localId !== localId); emit() }
export function clearFinished() { items = items.filter((i) => !['saved', 'rejected', 'cancelled'].includes(i.phase)); emit() }

/** After a reload: show unfinished transfers and ask for the same file again. */
export async function restorePersisted() {
  let all: [IDBValidKey, Persisted][] = []
  try { all = await entries<string, Persisted>() } catch { return }
  for (const [key, rec] of all) {
    if (typeof key !== 'string' || !key.startsWith('upload:')) continue
    const localId = key.slice('upload:'.length)
    if (get(localId)) continue
    requestKeys.set(localId, rec.requestKey)
    if (rec.b2) b2State.set(localId, rec.b2)
    items.push({ localId, name: rec.name, size: rec.size, intent: rec.intent, phase: 'needs-file', acked: 0, inflight: 0,
      message: 'Interrupted. Choose the same file again to resume.', transferId: rec.transferId, trackId: null, revId: null, attempts: 0, file: null })
  }
  emit()
}

/**
 * Reselection: filename, size and mtime prove nothing. Compare every committed chunk digest
 * against the reselected file's prefix before resuming.
 */
export async function reselect(localId: string, file: File) {
  const it = get(localId)
  if (!it) return
  if (file.size !== it.size) { patch(localId, { message: 'That file has a different size. Choose the original export.' }); return }
  const r = b2State.get(localId)
  if (backend().kind === 'b2') {
    patch(localId, { message: 'Checking the file…' })
    for (const [n, hash] of Object.entries(r?.partHashes ?? {})) {
      const i = Number(n)
      const blob = file.slice((i - 1) * PART_BYTES, Math.min(file.size, i * PART_BYTES))
      if ((await sha256Hex(await blob.arrayBuffer())) !== hash) {
        patch(localId, { message: 'This is not the same file that was being uploaded. Choose the original export, or cancel.' })
        return
      }
    }
    patch(localId, { file, phase: 'queued', message: null })
    startDigest(localId, file); pump(); return
  }
  if (!it.transferId) { patch(localId, { file, phase: 'queued' }); startDigest(localId, file); pump(); return }
  patch(localId, { message: 'Checking the file…' })
  try {
    const st = await api<TransferStatus>(`/api/transfers/${it.transferId}`)
    if (st.state === 'committed' && st.result) { patch(localId, { phase: 'saved', trackId: st.result.trackId, revId: st.result.revId, message: null }); await del(persistKey(localId)); return }
    for (const c of st.chunks) {
      const { start, end } = chunkBounds(c.index, file.size, st.chunkBytes)
      if ((await sha256Hex(await file.slice(start, end).arrayBuffer())) !== c.sha256) {
        patch(localId, { message: 'This is not the same file that was being uploaded. Choose the original export, or cancel.' })
        return
      }
    }
    patch(localId, { file, phase: 'queued', message: null, acked: st.offset })
    startDigest(localId, file)
    pump()
  } catch (e) {
    if (e instanceof ApiError && e.status === 410) {
      await del(persistKey(localId)).catch(() => undefined)
      requestKeys.set(localId, uuid())
      patch(localId, { file, transferId: null, phase: 'queued', message: null, acked: 0 })
      startDigest(localId, file); pump(); return
    }
    patch(localId, { message: (e as Error).message })
  }
}

export function replaceIntent(trackId: string, baseSeq: number, patchFields: PatchFields): TransferIntent {
  return { kind: 'replace', trackId, baseSeq, patch: patchFields }
}

export function useUploads(): UploadItem[] {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => items)
}
