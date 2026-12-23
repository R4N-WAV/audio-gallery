import { useSyncExternalStore } from 'react'
import type { TrackSummary } from '../shared/dto'
import { backend } from './backend'
import { announceFront, announcePlaying, connectCopies, type Handover } from './copies'
import { fetchAhead, forget, holdFetching, instantUrl, markInUse, type AudioSource } from './instant'
import { getGallery } from './store'

export type Actual = 'idle' | 'loading' | 'playing' | 'paused' | 'waiting' | 'seeking' | 'ended' | 'error' | 'blocked'

export interface PlayerState {
  trackId: string | null
  revisionId: string | null
  title: string
  desiredPlaying: boolean
  actual: Actual
  duration: number
  queueIds: string[]
  cursor: number
  message: string | null
  genericLockScreen: boolean
}

const audio = new Audio()
audio.preload = 'none'
let sourceGeneration = 0
let operationGeneration = 0
let lastPosition = 0
let pendingSeek: number | null = null
let startedAt = 0
/** A kept file starts within milliseconds; after this long something is wrong with it. */
const LOCAL_START_MS = 3000

let state: PlayerState = {
  trackId: null, revisionId: null, title: '', desiredPlaying: false, actual: 'idle', duration: NaN, queueIds: [], cursor: -1,
  message: null, genericLockScreen: localStorage.getItem('ag.genericLock') === '1',
}
const listeners = new Set<() => void>()
function set(p: Partial<PlayerState>) { state = { ...state, ...p }; listeners.forEach((l) => l()) }

export const media = audio
/** Position to show, also while the element is empty because this copy let go of its audio. */
export const playhead = () => (audio.hasAttribute('src') ? audio.currentTime : lastPosition)
// Exposed read-only for automated checks of actual element state.
;(window as unknown as { __agAudio?: HTMLAudioElement }).__agAudio = audio
export const getPlayer = () => state
export function usePlayer(): PlayerState { return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => state) }

const urlFor = (revId: string) => new URL(backend().listenUrl(revId), location.href).href
/** What the element was last given. Signed links rotate, so never compare events with a fresh one. */
let loadedUrl = ''
let loadedLink = ''
/** Set while the element plays a file kept on this device. */
let loadedLocal: string | null = null
function load(revId: string) {
  sourceGeneration++
  loadedLink = urlFor(revId)
  const id = backend().audioSource?.(revId)?.id
  const local = id ? instantUrl(id) : null
  loadedLocal = local ? id! : null
  loadedUrl = local ?? loadedLink
  if (local) markInUse(local); else holdFetching()
  audio.src = loadedUrl
}

const coarse = matchMedia('(pointer: coarse)').matches
const MB = 1024 * 1024
/** Keep what is likely to be played: the neighbours of the current recording, then the top of the list. */
export function prepare(top: TrackSummary[]) {
  const source = (t: TrackSummary | undefined, limit: number): AudioSource[] => {
    const s = t && backend().playable(t) ? backend().audioSource?.(t.currentRev) : null
    return s && s.bytes <= limit ? [s] : []
  }
  if (!backend().audioSource) return
  // A stream that is still starting gets the connection to itself.
  if (state.desiredPlaying && !loadedLocal && state.actual !== 'playing') return
  const { byId } = getGallery()
  const near = [1, 2, -1].flatMap((d) => (state.cursor < 0 ? [] : source(byId.get(state.queueIds[state.cursor + d] ?? ''), 60 * MB)))
  const thrifty = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true
  // Phones may be on mobile data: only small files there, unless next in line.
  const list = thrifty ? [] : top.slice(0, coarse ? 6 : 10).flatMap((t) => source(t, coarse ? 12 * MB : 60 * MB))
  const seen = new Set<string>()
  fetchAhead([...near, ...list].filter((s) => !seen.has(s.id) && seen.add(s.id)), top.slice(0, 20).flatMap((t) => source(t, Infinity)))
}

function doPlay() {
  const op = ++operationGeneration
  startedAt = Date.now()
  set({ desiredPlaying: true, message: null })
  announcePlaying(startedAt)
  // After hours of pause the signed link has rotated: continue from the same place on the new one.
  if (state.revisionId && !loadedLocal && urlFor(state.revisionId) !== loadedLink) {
    pendingSeek = audio.ended ? 0 : lastPosition
    load(state.revisionId)
  }
  const local = loadedLocal
  if (local) setTimeout(() => {
    if (op !== operationGeneration || loadedLocal !== local || state.actual === 'playing' || audio.currentTime > lastPosition) return
    void forget([local]); retry() // stream it instead
  }, LOCAL_START_MS)
  const p = audio.play()
  p.then(() => { if (op === operationGeneration) set({ actual: audio.paused ? state.actual : 'playing' }) }).catch((e: DOMException) => {
    if (op !== operationGeneration) return
    if (e.name === 'NotAllowedError') set({ actual: 'blocked', desiredPlaying: false, message: 'Tap to play' })
    else if (e.name === 'AbortError') { if (audio.paused) set({ actual: 'paused', desiredPlaying: false }) } else set({ actual: 'error', desiredPlaying: false, message: 'Playback failed. Tap to retry.' })
  })
}

/** Must be called synchronously from a user gesture: assigns a known URL and calls play() at once. */
export function playTrack(t: TrackSummary, queueIds: string[]) {
  if (!backend().playable(t)) return
  operationGeneration++
  audio.pause()
  pendingSeek = null
  lastPosition = 0
  load(t.currentRev)
  set({ trackId: t.id, revisionId: t.currentRev, title: t.title, actual: 'loading', duration: t.durationMs ? t.durationMs / 1000 : NaN,
    queueIds, cursor: queueIds.indexOf(t.id) })
  doPlay()
  updateSession()
}

export function toggle() {
  if (!state.trackId) return
  if (state.actual === 'error') { retry(); return }
  if (audio.paused || state.actual === 'blocked') doPlay()
  else { operationGeneration++; set({ desiredPlaying: false }); audio.pause() }
}

export function pause() { operationGeneration++; set({ desiredPlaying: false }); audio.pause() }

/**
 * Let go of the audio completely, so nothing is left for the system to resume, but remember the place:
 * the next play loads it again and continues there.
 */
export function release() {
  if (!state.trackId) return
  operationGeneration++; sourceGeneration++
  if (audio.hasAttribute('src')) lastPosition = audio.ended ? 0 : audio.currentTime || lastPosition
  loadedUrl = 'released'; loadedLink = ''; loadedLocal = null; pendingSeek = null
  audio.pause()
  audio.removeAttribute('src')
  audio.load()
  set({ desiredPlaying: false, actual: 'paused', message: null })
  clearSession()
}
/** Silence and forget: the recording is gone, or this device signed out. */
export function stop() {
  if (!state.trackId) return
  release()
  lastPosition = 0
  set({ trackId: null, revisionId: null, title: '', actual: 'idle', duration: NaN, queueIds: [], cursor: -1 })
}

export function retry() {
  if (!state.revisionId) return
  const pos = lastPosition
  load(state.revisionId)
  pendingSeek = pos
  set({ actual: 'loading' })
  doPlay()
}

export function seek(seconds: number) {
  if (!Number.isFinite(seconds)) return
  const d = Number.isFinite(audio.duration) ? audio.duration : state.duration
  const t = Math.max(0, Math.min(Number.isFinite(d) ? d : seconds, seconds))
  if (audio.readyState >= 1) audio.currentTime = t
  else pendingSeek = t
  lastPosition = t
}

/** Advance in the snapshot queue, resolving each entry's latest ready version. Skips unavailable once. */
function advance(dir: 1 | -1): boolean {
  const { byId } = getGallery()
  const q = state.queueIds
  for (let i = state.cursor + dir, steps = 0; i >= 0 && i < q.length && steps < q.length; i += dir, steps++) {
    const t = byId.get(q[i]!)
    if (t && backend().playable(t)) {
      const skipped = steps
      playTrack(t, q)
      if (skipped) set({ message: `Skipped ${skipped} recording${skipped > 1 ? 's' : ''} that ${skipped > 1 ? 'are' : 'is'} not playable yet.` })
      return true
    }
  }
  return false
}
export function next() { if (!advance(1)) set({ message: 'End of list.' }) }
export function previous() {
  if (audio.currentTime > 3) { seek(0); return }
  if (!advance(-1)) seek(0)
}

/** Explicit switch to a newer version, always from the start. */
export function playNewVersion() {
  const t = state.trackId ? getGallery().byId.get(state.trackId) : null
  if (t && backend().playable(t)) playTrack(t, state.queueIds)
}

export function setGenericLockScreen(on: boolean) {
  localStorage.setItem('ag.genericLock', on ? '1' : '0')
  set({ genericLockScreen: on }); updateSession()
}

/**
 * Lock screen, headset and car controls. Play and pause deliberately have no handler: the browser
 * then drives the element itself. With a handler, WebKit runs page code instead, and drops the
 * button press when iOS has suspended the page. The element's own events keep the screen in step.
 */
function updateSession() {
  const ms = navigator.mediaSession
  if (!ms) return
  try {
    ms.metadata = new MediaMetadata({ title: state.genericLockScreen ? 'Audio Gallery' : state.title, artist: state.genericLockScreen ? '' : getGallery().data?.appName ?? '',
      artwork: [{ src: new URL(`${import.meta.env.BASE_URL}artwork.png`, location.href).href, sizes: '512x512', type: 'image/png' }] })
    const single = state.queueIds.length < 2
    const handlers: [MediaSessionAction, MediaSessionActionHandler | null][] = [
      ['previoustrack', state.cursor > 0 ? () => previous() : null],
      ['nexttrack', state.cursor >= 0 && state.cursor < state.queueIds.length - 1 ? () => next() : null],
      ['seekto', (d) => { if (d.seekTime != null) seek(d.seekTime) }],
      // iOS shows skip buttons in place of next/previous, so offer them only for a single recording.
      ['seekbackward', single ? (d) => seek(audio.currentTime - (d.seekOffset ?? 10)) : null],
      ['seekforward', single ? (d) => seek(audio.currentTime + (d.seekOffset ?? 10)) : null],
    ]
    for (const [a, h] of handlers) { try { ms.setActionHandler(a, h) } catch { /* unsupported action */ } }
  } catch { /* MediaSession unavailable */ }
}

function clearSession() {
  const ms = navigator.mediaSession
  if (!ms) return
  ms.metadata = null
  for (const a of ['previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward'] as const) { try { ms.setActionHandler(a, null) } catch { /* unsupported action */ } }
}

function current(gen: number) { return gen === sourceGeneration && audio.currentSrc === loadedUrl }
function on(ev: string, fn: () => void) { audio.addEventListener(ev, () => { if (current(sourceGeneration)) fn() }) }

on('loadedmetadata', () => {
  set({ duration: audio.duration })
  if (pendingSeek != null) { audio.currentTime = Math.min(pendingSeek, audio.duration || pendingSeek); pendingSeek = null }
})
// Play and pause may come from the lock screen, a headset, a phone call or another app.
on('play', () => {
  if (audio.paused || state.desiredPlaying) return
  startedAt = Date.now()
  set({ desiredPlaying: true })
  announcePlaying(startedAt)
})
on('playing', () => { set({ desiredPlaying: true, actual: 'playing', message: null }); updateSession() })
on('pause', () => {
  if (!audio.paused || audio.ended) return
  set({ desiredPlaying: false, actual: 'paused' })
  // Out of sight, another app may have taken the sound. iOS would start this page again when that app
  // stops, on top of whatever comes next; pausing once more during the interruption cancels that.
  if (document.visibilityState === 'hidden') audio.pause()
})
on('waiting', () => { if (state.desiredPlaying) set({ actual: 'waiting' }) })
on('seeking', () => set({ actual: 'seeking' }))
on('seeked', () => set({ actual: audio.paused ? 'paused' : 'playing' }))
on('timeupdate', () => { lastPosition = audio.currentTime })
on('ended', () => { set({ actual: 'ended', desiredPlaying: false }); if (!advance(1)) set({ message: null }) })
let lastRecovery = -Infinity
on('error', () => {
  const local = loadedLocal
  if (local) void forget([local]) // unreadable local file: stream it instead
  // Nobody asked for sound (the system dropped a paused file): stay silent and load afresh on the next play.
  if (!state.desiredPlaying) { release(); return }
  if (local) { retry(); return }
  // A connection that died while paused surfaces on resume: reopen it once before saying anything.
  if (navigator.onLine && performance.now() - lastRecovery > 30_000) { lastRecovery = performance.now(); retry(); return }
  set({ actual: 'error', desiredPlaying: false, message: navigator.onLine ? 'This recording could not be loaded. Tap to retry.' : 'Offline. Tap to retry when connected.' })
})

connectCopies({
  startedAt: () => startedAt,
  isPlaying: () => state.trackId !== null && (state.desiredPlaying || (audio.hasAttribute('src') && !audio.paused)),
  release: () => {
    const { trackId, revisionId, title, duration, queueIds } = state
    release()
    return trackId && revisionId ? { trackId, revisionId, title, duration, queueIds, position: lastPosition } : null
  },
  adopt: (h: Handover) => {
    lastPosition = h.position
    set({ trackId: h.trackId, revisionId: h.revisionId, title: h.title, duration: h.duration, queueIds: h.queueIds,
      cursor: h.queueIds.indexOf(h.trackId), actual: 'paused', desiredPlaying: false, message: null })
  },
})
/** This copy is in front of the listener: on phones, take over from any copy that plays unseen. */
export function comeToFront() { if (coarse && document.visibilityState === 'visible' && !state.desiredPlaying) announceFront() }

// Closing the page ends its audio. Locking the phone or switching apps does not fire pagehide.
window.addEventListener('pagehide', release)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.trackId) return
  // Events can be lost while the page was frozen: show what the element really does.
  if (audio.paused && state.desiredPlaying && state.actual !== 'loading') set({ desiredPlaying: false, actual: 'paused' })
  else if (!audio.paused && !state.desiredPlaying) set({ desiredPlaying: true, actual: 'playing' })
})
