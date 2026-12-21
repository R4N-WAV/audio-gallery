import { useSyncExternalStore } from 'react'
import type { TrackSummary } from '../shared/dto'
import { backend } from './backend'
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

let state: PlayerState = {
  trackId: null, revisionId: null, title: '', desiredPlaying: false, actual: 'idle', duration: NaN, queueIds: [], cursor: -1,
  message: null, genericLockScreen: localStorage.getItem('ag.genericLock') === '1',
}
const listeners = new Set<() => void>()
function set(p: Partial<PlayerState>) { state = { ...state, ...p }; listeners.forEach((l) => l()) }

export const media = audio
// Exposed read-only for automated checks of actual element state.
;(window as unknown as { __agAudio?: HTMLAudioElement }).__agAudio = audio
export const getPlayer = () => state
export function usePlayer(): PlayerState { return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => state) }

const expectedSrc = () => (state.revisionId ? new URL(backend().listenUrl(state.revisionId), location.href).href : '')

function doPlay() {
  const op = ++operationGeneration
  set({ desiredPlaying: true, message: null })
  const p = audio.play()
  p.then(() => { if (op === operationGeneration) set({ actual: audio.paused ? state.actual : 'playing' }) }).catch((e: DOMException) => {
    if (op !== operationGeneration) return
    if (e.name === 'NotAllowedError') set({ actual: 'blocked', desiredPlaying: false, message: 'Tap to play' })
    else if (e.name === 'AbortError') { /* intentional switch */ } else set({ actual: 'error', desiredPlaying: false, message: 'Playback failed. Tap to retry.' })
  })
}

/** Must be called synchronously from a user gesture: assigns a known URL and calls play() at once. */
export function playTrack(t: TrackSummary, queueIds: string[]) {
  if (!backend().playable(t)) return
  operationGeneration++
  audio.pause()
  sourceGeneration++
  pendingSeek = null
  lastPosition = 0
  audio.src = backend().listenUrl(t.currentRev)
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

export function retry() {
  if (!state.revisionId) return
  const pos = lastPosition
  sourceGeneration++
  audio.src = backend().listenUrl(state.revisionId)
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

function updateSession() {
  const ms = navigator.mediaSession
  if (!ms) return
  try {
    ms.metadata = new MediaMetadata({ title: state.genericLockScreen ? 'Audio Gallery' : state.title, artist: state.genericLockScreen ? '' : getGallery().data?.appName ?? '' })
    const handlers: [MediaSessionAction, MediaSessionActionHandler | null][] = [
      ['play', () => doPlay()], ['pause', () => pause()],
      ['previoustrack', state.cursor > 0 ? () => previous() : null],
      ['nexttrack', state.cursor >= 0 && state.cursor < state.queueIds.length - 1 ? () => next() : null],
      ['seekto', (d) => { if (d.seekTime != null) seek(d.seekTime) }],
      ['seekbackward', (d) => seek(audio.currentTime - (d.seekOffset ?? 10))],
      ['seekforward', (d) => seek(audio.currentTime + (d.seekOffset ?? 10))],
    ]
    for (const [a, h] of handlers) { try { ms.setActionHandler(a, h) } catch { /* unsupported action */ } }
  } catch { /* MediaSession unavailable */ }
}

function current(gen: number) { return gen === sourceGeneration && audio.currentSrc === expectedSrc() }
function on(ev: string, fn: () => void) { audio.addEventListener(ev, () => { if (current(sourceGeneration)) fn() }) }

on('loadedmetadata', () => {
  set({ duration: audio.duration })
  if (pendingSeek != null) { audio.currentTime = Math.min(pendingSeek, audio.duration || pendingSeek); pendingSeek = null }
})
on('playing', () => set({ actual: 'playing', message: null }))
on('pause', () => { if (!audio.ended) set({ actual: 'paused' }) })
on('waiting', () => { if (state.desiredPlaying) set({ actual: 'waiting' }) })
on('seeking', () => set({ actual: 'seeking' }))
on('seeked', () => set({ actual: audio.paused ? 'paused' : 'playing' }))
on('timeupdate', () => { lastPosition = audio.currentTime })
on('ended', () => { set({ actual: 'ended', desiredPlaying: false }); if (!advance(1)) set({ message: null }) })
on('error', () => set({ actual: 'error', desiredPlaying: false, message: navigator.onLine ? 'This recording could not be loaded. Tap to retry.' : 'Offline. Tap to retry when connected.' }))
