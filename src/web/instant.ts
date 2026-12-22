/**
 * Playback without waiting: audio that is likely to be played next is kept on this device, so a tap
 * plays a local file instead of starting a download. Versions never change, so a kept file is never
 * stale. The set lives in Cache Storage (bounded, least recently used goes first) and is removed on
 * sign-out. Serverless mode only; everything here is best effort and falls back to streaming.
 */
export interface AudioSource { id: string; url: string; bytes: number; type: string }

const CACHE = 'ag.audio.v1'
const INDEX = 'ag.audio.index'
const MAX_KEPT = 400 * 1024 * 1024
const MAX_OPEN = 24
const RETRY_AFTER = 60_000

type Index = Record<string, { bytes: number; used: number }>
const readIndex = (): Index => { try { return JSON.parse(localStorage.getItem(INDEX) ?? '{}') as Index } catch { return {} } }
const writeIndex = (i: Index) => { try { localStorage.setItem(INDEX, JSON.stringify(i)) } catch { /* full or private */ } }
const requestFor = (id: string) => new URL(`kept-audio/${encodeURIComponent(id)}`, document.baseURI).href

/** Object URLs ready for a synchronous play(), most recently wanted last. */
const open = new Map<string, string>()
const failed = new Map<string, number>()
let wanted: AudioSource[] = []
let inUse: string | null = null
let running = false
let epoch = 0
let fetching: { id: string; abort: AbortController } | null = null

const store = async () => { try { return await caches.open(CACHE) } catch { return null } }

function reveal(id: string, blob: Blob) {
  open.set(id, URL.createObjectURL(blob))
  for (const [k, url] of open) {
    if (open.size <= MAX_OPEN) break
    if (url === inUse || wanted.some((w) => w.id === k)) continue
    URL.revokeObjectURL(url); open.delete(k)
  }
}

/** Synchronous so a tap can use it: the local file, when it is already here. */
export function instantUrl(id: string): string | null {
  const url = open.get(id)
  if (!url) return null
  const i = readIndex()
  if (i[id]) { i[id].used = Date.now(); writeIndex(i) }
  return url
}
/** The file being played is never released underneath the player. */
export function markInUse(url: string) { inUse = url }

async function keep(c: Cache, id: string, blob: Blob) {
  const i = readIndex()
  i[id] = { bytes: blob.size, used: Date.now() }
  let total = Object.values(i).reduce((n, e) => n + e.bytes, 0)
  for (const [k, e] of Object.entries(i).sort((a, b) => a[1].used - b[1].used)) {
    if (total <= MAX_KEPT) break
    if (k === id) continue
    total -= e.bytes; delete i[k]
    await c.delete(requestFor(k))
  }
  await c.put(requestFor(id), new Response(blob, { headers: { 'content-type': blob.type } }))
  writeIndex(i)
}

async function run() {
  if (running) return
  running = true
  try {
    const c = await store()
    for (;;) {
      const at = epoch
      // Files already on this device first: they need no network and must not queue behind downloads.
      const kept = readIndex()
      const due = wanted.filter((w) => !open.has(w.id) && Date.now() - (failed.get(w.id) ?? -Infinity) > RETRY_AFTER)
      const next = due.find((w) => kept[w.id]) ?? due[0]
      if (!next) return
      try {
        const hit = await c?.match(requestFor(next.id))
        if (hit) { const b = await hit.blob(); if (at === epoch) reveal(next.id, b); continue }
        const abort = new AbortController()
        fetching = { id: next.id, abort }
        const res = await fetch(next.url, { signal: abort.signal })
        if (!res.ok) throw new Error(String(res.status))
        const blob = new Blob([await res.arrayBuffer()], { type: next.type })
        if (at !== epoch) continue // signed out meanwhile
        try { if (c) await keep(c, next.id, blob) } catch { /* no room: memory only */ }
        // Reading it back lets the browser serve it from disk instead of memory.
        const stored = await c?.match(requestFor(next.id)).catch(() => undefined)
        const ready = stored ? await stored.blob() : blob
        if (at === epoch) reveal(next.id, ready)
        else await c?.delete(requestFor(next.id))
      } catch (e) {
        if ((e as Error).name === 'AbortError') { if (!wanted.some((w) => w.id === next.id)) continue; return }
        failed.set(next.id, Date.now())
      } finally { fetching = null }
    }
  } finally { running = false }
}

/** Most important first; `ifKept` is only opened when it is already on this device. Replaces the previous wish list. */
export function fetchAhead(list: AudioSource[], ifKept: AudioSource[] = []) {
  const kept = readIndex()
  wanted = [...list, ...ifKept.filter((k) => kept[k.id] && !list.some((w) => w.id === k.id))]
  if (fetching && !wanted.some((w) => w.id === fetching!.id)) fetching.abort.abort()
  void run()
}
/** A recording is being streamed right now: leave it the whole connection. */
export function holdFetching() { wanted = []; fetching?.abort.abort() }

export async function forget(ids: string[]) {
  const i = readIndex()
  for (const id of ids) { const u = open.get(id); if (u) URL.revokeObjectURL(u); open.delete(id); delete i[id] }
  writeIndex(i)
  const c = await store()
  await Promise.all(ids.map((id) => c?.delete(requestFor(id))))
}
export async function forgetAll() {
  epoch++
  holdFetching()
  for (const u of open.values()) URL.revokeObjectURL(u)
  open.clear(); failed.clear()
  try { localStorage.removeItem(INDEX); await caches.delete(CACHE) } catch { /* unavailable */ }
}
