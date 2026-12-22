import { useSyncExternalStore } from 'react'
import type { GalleryResponse, TrackSummary } from '../shared/dto'
import { backend } from './backend'

export type LoadState = 'loading' | 'ready' | 'error' | 'connect'
export interface GalleryState {
  load: LoadState
  offline: boolean
  data: GalleryResponse | null
  byId: Map<string, TrackSummary>
  error: string | null
}

let state: GalleryState = { load: 'loading', offline: false, data: null, byId: new Map(), error: null }
const listeners = new Set<() => void>()
function set(next: Partial<GalleryState>) { state = { ...state, ...next }; listeners.forEach((l) => l()) }

let etag: string | null = null
let generation = 0
let timer: number | undefined
let failures = 0
let extraBusy = () => false

export function isProcessing(t: TrackSummary): boolean {
  return ['received', 'verified', 'encoding'].includes(t.phase) ||
    (t.candidate !== null && ['received', 'verified', 'encoding'].includes(t.candidate.phase))
}

/** Conditional fetch of the compact index. Older responses are ignored by generation and sequence. */
export async function refresh(): Promise<void> {
  const gen = ++generation
  try {
    const r = await backend().fetchGallery(etag)
    if (gen !== generation) return
    if (r.status === 'connect') { failures = 0; set({ load: 'connect', data: null, byId: new Map(), offline: false }); return }
    if (r.status === 'not-modified') { failures = 0; set({ offline: false, load: state.data ? 'ready' : state.load }); return }
    const data: GalleryResponse = r.data
    if (state.data && data.seq < state.data.seq) return
    etag = r.etag
    failures = 0
    set({ data, byId: new Map(data.tracks.map((t) => [t.id, t])), load: 'ready', offline: false, error: null })
  } catch (e) {
    if (gen !== generation) return
    failures++
    if (state.data) set({ offline: true })
    else set({ load: 'error', error: (e as Error).message || 'The gallery server could not be reached.' })
  } finally {
    if (gen === generation) schedule()
  }
}

function schedule() {
  clearTimeout(timer)
  if (document.visibilityState === 'hidden') return
  const busy = extraBusy() || (state.data?.tracks.some(isProcessing) ?? false)
  // Serverless storage bills listings: poll gently and rely on focus/visibility refreshes.
  const base = backend().kind === 'b2' ? (busy ? 5000 : 60_000) : busy ? 2000 : 10_000
  const delay = failures ? Math.min(60_000, base * 2 ** Math.min(failures, 5)) : base
  timer = window.setTimeout(() => void refresh(), delay)
}

export function startPolling(busy: () => boolean) {
  extraBusy = busy
  const now = () => { if (document.visibilityState === 'visible') void refresh() }
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? clearTimeout(timer) : now()))
  window.addEventListener('focus', now)
  window.addEventListener('pageshow', now)
  window.addEventListener('online', now)
  // Show the list this device already has at once; the network answer follows.
  void (backend().cached?.() ?? Promise.resolve(null)).catch(() => null).then((data) => {
    if (data && !state.data) set({ data, byId: new Map(data.tracks.map((t) => [t.id, t])), load: 'ready' })
  })
  void refresh()
}

export function resetEtag() { etag = null }
export function retryNow() { failures = 0; if (!state.data) set({ load: 'loading', error: null }); void refresh() }

export function useGallery(): GalleryState {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => state)
}
export function getGallery(): GalleryState { return state }
