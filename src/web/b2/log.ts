/**
 * Append-only change log stored as one small object per event (events/<15-digit ms>-<uuid>.json).
 * Two devices never overwrite each other: every write is a new key, and the state is a pure fold.
 * The fold mirrors the server's publication rules: a replacement publishes only when its listening
 * copy is ready and the track's edit sequence still matches; otherwise it becomes a conflict.
 */
import type { CandidateSummary, GalleryResponse, Kind, NoteDto, PatchFields, Phase, RevisionDescriptor, TrackDetail, TrackSummary } from '../../shared/dto'
import { SCHEMA_VERSION } from '../../shared/dto'

export type GalleryEvent =
  | { type: 'upload.saved'; trackId: string; revId: string; sourceName: string; bytes: number; sha256: string; format: 'wav'
      sampleRate: number; channels: number; frames: number; durationMs: number; warnings: string[]; originalKey: string
      newTrack: { title: string; galleryMs: number; addedMs: number } | null; replace: { baseSeq: number; patch: PatchFields } | null }
  | { type: 'revision.listen'; revId: string; key: string; bytes: number; recipe: string }
  | { type: 'revision.failed'; revId: string; code: string; message: string }
  | { type: 'track.edited'; trackId: string; baseSeq: number; patch: PatchFields }
  | { type: 'note.added'; noteId: string; trackId: string; revId: string | null; body: string; createdMs: number }
  | { type: 'track.restored'; trackId: string; revId: string; baseSeq: number }
  | { type: 'candidate.resolved'; trackId: string; revId: string; action: 'publish' | 'dismiss'; applyEdits: boolean; baseSeq: number }
  | { type: 'track.deleted'; trackId: string }

export interface StoredEvent { key: string; at: number; event: GalleryEvent }

interface Rev {
  id: string; trackId: string; sourceName: string; bytes: number; sha256: string; format: string
  sampleRate: number; channels: number; frames: number; durationMs: number; warnings: string[]; originalKey: string
  createdMs: number; listenKey: string | null; phase: Phase; error: { code: string; message: string } | null
  candidate: boolean; replace: { baseSeq: number; patch: PatchFields } | null
  publishedMs: number | null; restoredMs: number | null
}
interface Track { id: string; title: string; kind: Kind; galleryMs: number; addedMs: number; editSeq: number; currentRev: string; notes: NoteDto[] }

export interface LibraryState {
  seq: number
  lastKey: string | null
  /** Keys already applied (recent window), so overlapping re-lists never apply an event twice. */
  seen: Set<string>
  /** Events that refer to a track or version not seen yet (clock skew between devices); retried after each upload. */
  pending: StoredEvent[]
  tracks: Map<string, Track>
  revs: Map<string, Rev>
  /** Edits that arrived on a stale sequence; the writer reports them as "changed on another device". */
  rejectedEdits: Set<string>
  /** Deleted tracks: later or late-arriving events about them are dropped, never held. */
  deleted: Set<string>
}

export function emptyState(): LibraryState { return { seq: 0, lastKey: null, seen: new Set(), pending: [], tracks: new Map(), revs: new Map(), rejectedEdits: new Set(), deleted: new Set() } }

/** Re-list this far back on every poll: another device's clock may be behind. */
export const OVERLAP_MS = 15 * 60_000

export function eventKey(at: number, id: string): string { return `events/${String(at).padStart(15, '0')}-${id}.json` }
export function keyTime(key: string): number { return Number(/events\/(\d{15})-/.exec(key)?.[1] ?? 0) }

function applyPatch(t: Track, p: PatchFields) {
  if (p.title !== undefined) t.title = p.title
  if (p.galleryMs !== undefined) t.galleryMs = p.galleryMs
  if (p.kind !== undefined) t.kind = p.kind
}

/**
 * Apply events in key order, each exactly once. An event whose track or version is not known yet is held
 * and retried after the next upload event, so a device with a slow clock cannot lose a comment.
 */
export function fold(s: LibraryState, events: StoredEvent[]): LibraryState {
  for (const ev of events.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    if (s.seen.has(ev.key)) continue
    s.seen.add(ev.key)
    if (!s.lastKey || ev.key > s.lastKey) s.lastKey = ev.key
    s.seq++
    let ok = true
    try { ok = applyOne(s, ev.key, ev.at, ev.event) } catch { /* a malformed event never breaks the library */ }
    if (!ok) s.pending.push(ev)
    else if (ev.event.type === 'upload.saved' && s.pending.length) {
      const retry = s.pending; s.pending = []
      for (const p of retry) { let done = true; try { done = applyOne(s, p.key, p.at, p.event) } catch { /* skip */ } if (!done) s.pending.push(p) }
    }
  }
  // Keys older than the overlap window are never listed again; forget them.
  const floor = keyTime(s.lastKey ?? '') - 2 * OVERLAP_MS
  if (s.seen.size > 5000) for (const k of s.seen) if (keyTime(k) < floor) s.seen.delete(k)
  return s
}

/** Returns false when the event refers to something not seen yet (it will be retried). */
function applyOne(s: LibraryState, key: string, at: number, e: GalleryEvent): boolean {
  const tid = 'trackId' in e ? e.trackId : 'revId' in e ? s.revs.get(e.revId)?.trackId : undefined
  if (tid && s.deleted.has(tid)) return true
  switch (e.type) {
    case 'track.deleted': {
      s.deleted.add(e.trackId)
      s.tracks.delete(e.trackId)
      for (const [id, r] of s.revs) if (r.trackId === e.trackId) s.revs.delete(id)
      s.pending = s.pending.filter((p) => !('trackId' in p.event) || p.event.trackId !== e.trackId)
      return true
    }
    case 'upload.saved': {
      if (s.revs.has(e.revId)) return true
      const rev: Rev = { id: e.revId, trackId: e.trackId, sourceName: e.sourceName, bytes: e.bytes, sha256: e.sha256, format: e.format,
        sampleRate: e.sampleRate, channels: e.channels, frames: e.frames, durationMs: e.durationMs, warnings: e.warnings ?? [],
        originalKey: e.originalKey, createdMs: at, listenKey: null, phase: 'verified', error: null, candidate: false, replace: null,
        publishedMs: null, restoredMs: null }
      if (e.newTrack) {
        if (s.tracks.has(e.trackId)) return true
        s.revs.set(rev.id, rev)
        s.tracks.set(e.trackId, { id: e.trackId, title: e.newTrack.title, kind: 'unclassified', galleryMs: e.newTrack.galleryMs,
          addedMs: e.newTrack.addedMs, editSeq: 1, currentRev: rev.id, notes: [] })
      } else if (e.replace) {
        const t = s.tracks.get(e.trackId)
        if (!t) return false
        // A newer candidate supersedes an older one that is not still preparing.
        for (const r of s.revs.values()) if (r.trackId === t.id && r.candidate) { r.candidate = false; if (r.phase === 'conflict') r.phase = 'ready' }
        rev.candidate = true
        rev.replace = e.replace
        s.revs.set(rev.id, rev)
      }
      return true
    }
    case 'revision.listen': {
      const r = s.revs.get(e.revId)
      if (!r) return false
      if (r.listenKey) return true
      r.listenKey = e.key
      r.error = null
      const t = s.tracks.get(r.trackId)!
      if (t.currentRev === r.id) { r.phase = 'ready'; r.publishedMs ??= at }
      else if (r.candidate && r.replace && r.replace.baseSeq === t.editSeq) {
        t.currentRev = r.id; applyPatch(t, r.replace.patch); t.editSeq++
        r.candidate = false; r.phase = 'ready'; r.publishedMs = at
      } else if (r.candidate) r.phase = 'conflict'
      else r.phase = 'ready'
      return true
    }
    case 'revision.failed': {
      const r = s.revs.get(e.revId)
      if (!r) return false
      if (r.listenKey) return true
      r.phase = 'preview_failed'
      r.error = { code: e.code, message: e.message }
      return true
    }
    case 'track.edited': {
      const t = s.tracks.get(e.trackId)
      if (!t) return false
      if (e.baseSeq !== t.editSeq) { s.rejectedEdits.add(key); return true }
      applyPatch(t, e.patch); t.editSeq++
      return true
    }
    case 'note.added': {
      const t = s.tracks.get(e.trackId)
      if (!t) return false
      if (t.notes.some((n) => n.id === e.noteId)) return true
      t.notes.push({ id: e.noteId, trackId: e.trackId, revisionId: e.revId, body: e.body, createdMs: e.createdMs })
      return true
    }
    case 'track.restored': {
      const t = s.tracks.get(e.trackId), r = s.revs.get(e.revId)
      if (!t || !r) return false
      if (r.trackId !== t.id || r.phase !== 'ready' || r.candidate) return true
      if (e.baseSeq !== t.editSeq) { s.rejectedEdits.add(key); return true }
      t.currentRev = r.id; t.editSeq++; r.restoredMs = at
      return true
    }
    case 'candidate.resolved': {
      const t = s.tracks.get(e.trackId), r = s.revs.get(e.revId)
      if (!t || !r) return false
      if (!r.candidate) return true
      if (e.baseSeq !== t.editSeq) { s.rejectedEdits.add(key); return true }
      if (e.action === 'dismiss') { r.candidate = false; if (r.phase === 'conflict') r.phase = 'ready'; return true }
      if (r.phase !== 'conflict') return true
      t.currentRev = r.id
      if (e.applyEdits && r.replace) applyPatch(t, r.replace.patch)
      t.editSeq++; r.candidate = false; r.phase = 'ready'; r.publishedMs = at
      return true
    }
  }
  return true
}

function summary(s: LibraryState, t: Track): TrackSummary {
  const r = s.revs.get(t.currentRev)!
  const c = [...s.revs.values()].find((x) => x.trackId === t.id && x.candidate) ?? null
  const candidate: CandidateSummary | null = c ? {
    revId: c.id, phase: c.phase, sourceName: c.sourceName, bytes: c.bytes, durationMs: c.durationMs,
    errorCode: c.error?.code ?? null, errorMessage: c.error?.message ?? null,
  } : null
  return {
    id: t.id, title: t.title, kind: t.kind, galleryMs: t.galleryMs, addedMs: t.addedMs, editSeq: t.editSeq, currentRev: r.id,
    phase: r.phase, durationMs: r.durationMs, size: r.bytes, sourceName: r.sourceName, format: r.format, sampleRate: r.sampleRate,
    channels: r.channels, noteCount: t.notes.length, warnings: r.warnings, errorMessage: r.error?.message ?? null, candidate,
  }
}

export function toGallery(s: LibraryState, appName: string, zone: string): GalleryResponse {
  const tracks = [...s.tracks.values()].map((t) => summary(s, t))
    .sort((a, b) => b.galleryMs - a.galleryMs || b.addedMs - a.addedMs || (a.id < b.id ? 1 : -1))
  return { schema: SCHEMA_VERSION, seq: s.seq, libraryZone: zone, appName, maxSourceBytes: 1024 ** 3, tracks, rejected: [] }
}

export function toDetail(s: LibraryState, id: string): TrackDetail | null {
  const t = s.tracks.get(id)
  if (!t) return null
  const revisions: RevisionDescriptor[] = [...s.revs.values()].filter((r) => r.trackId === id)
    .sort((a, b) => b.createdMs - a.createdMs).map((r) => ({
      id: r.id, sourceName: r.sourceName, format: r.format, bytes: r.bytes, sha256: r.sha256, createdMs: r.createdMs, phase: r.phase,
      sampleRate: r.sampleRate, channels: r.channels, durationMs: r.durationMs, isCurrent: r.id === t.currentRev, isCandidate: r.candidate,
      publishedMs: r.publishedMs, restoredMs: r.restoredMs, errorCode: r.error?.code ?? null, errorMessage: r.error?.message ?? null, warnings: r.warnings,
    }))
  const c = [...s.revs.values()].find((r) => r.trackId === id && r.candidate)
  return { track: summary(s, t), revisions, candidatePatch: c?.replace?.patch ?? null, candidateBaseSeq: c?.replace?.baseSeq ?? null }
}

export function notesOf(s: LibraryState, id: string): NoteDto[] {
  return [...(s.tracks.get(id)?.notes ?? [])].sort((a, b) => a.createdMs - b.createdMs || (a.id < b.id ? -1 : 1))
}

export function revisionKeys(s: LibraryState, revId: string): { original: string; listen: string | null; sourceName: string } | null {
  const r = s.revs.get(revId)
  return r ? { original: r.originalKey, listen: r.listenKey, sourceName: r.sourceName } : null
}

/** Revisions saved here but still without a listening copy or a recorded failure. */
export function pendingListening(s: LibraryState): string[] {
  return [...s.revs.values()].filter((r) => !r.listenKey && r.phase === 'verified').map((r) => r.id)
}

/** Serializable snapshot so a returning device folds only new events. */
export function serialize(s: LibraryState): string {
  return JSON.stringify({ seq: s.seq, lastKey: s.lastKey, seen: [...s.seen], pending: s.pending, tracks: [...s.tracks.values()], revs: [...s.revs.values()], rejectedEdits: [...s.rejectedEdits], deleted: [...s.deleted] })
}
export function deserialize(raw: string): LibraryState {
  const o = JSON.parse(raw) as { seq: number; lastKey: string | null; seen?: string[]; pending?: StoredEvent[]; tracks: Track[]; revs: Rev[]; rejectedEdits: string[]; deleted?: string[] }
  return { seq: o.seq, lastKey: o.lastKey, seen: new Set(o.seen ?? []), pending: o.pending ?? [], tracks: new Map(o.tracks.map((t) => [t.id, t])),
    revs: new Map(o.revs.map((r) => [r.id, r])), rejectedEdits: new Set(o.rejectedEdits), deleted: new Set(o.deleted ?? []) }
}

/** Time for a new event key: never earlier than anything this device has already seen. */
export function nextEventTime(s: LibraryState, now = Date.now()): number { return Math.max(now, keyTime(s.lastKey ?? '') + 1) }

/** Where a poll should start listing: an overlap window before the newest key seen. */
export function listStartAfter(s: LibraryState): string | undefined {
  if (!s.lastKey) return undefined
  return `events/${String(Math.max(0, keyTime(s.lastKey) - OVERLAP_MS)).padStart(15, '0')}`
}
