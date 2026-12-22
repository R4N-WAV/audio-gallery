import type { GalleryResponse, NoteDto, NotesPage, PatchFields, TrackDetail, TrackSummary } from '../shared/dto'
import type { AudioSource } from './instant'
import { api, listenUrl as serverListen, originalUrl as serverOriginal } from './api'

export type GalleryFetch = { status: 'not-modified' } | { status: 'ok'; data: GalleryResponse; etag: string | null } | { status: 'connect' }

/** Everything the UI needs from where the library lives: a self-hosted server, or the owner's own B2 bucket. */
export interface Backend {
  kind: 'server' | 'b2'
  fetchGallery(etag: string | null): Promise<GalleryFetch>
  getTrack(id: string): Promise<TrackDetail>
  listNotes(id: string): Promise<NoteDto[]>
  postNote(trackId: string, note: { id: string; body: string; revisionId: string | null }): Promise<NoteDto>
  patchTrack(id: string, editSeq: number, patch: PatchFields): Promise<void>
  restore(id: string, revId: string, editSeq: number): Promise<void>
  retry(revId: string): Promise<void>
  resolveCandidate(id: string, action: 'publish' | 'dismiss', applyEdits: boolean, editSeq: number): Promise<void>
  /** Synchronous so a tap can assign it and call play() at once. Stable per revision within a session. */
  listenUrl(revId: string): string
  originalUrl(revId: string): string
  /** What to keep on this device for instant playback. Absent where recordings are only streamed. */
  audioSource?(revId: string): AudioSource | null
  /** The list as this device last saw it, before any network answer. */
  cached?(): Promise<GalleryResponse | null>
  /** Delete a track with all its versions and comments. Absent where the backend doesn't offer it. */
  deleteTrack?(id: string): Promise<void>
  /** Whether a row may start playback (B2 can stream the original while the listening copy is pending). */
  playable(t: TrackSummary): boolean
}

export const serverBackend: Backend = {
  kind: 'server',
  async fetchGallery(etag) {
    const res = await fetch('/api/gallery', { headers: etag ? { 'If-None-Match': etag } : {}, credentials: 'same-origin', cache: 'no-store' })
    if (res.status === 304) return { status: 'not-modified' }
    if (!res.ok) {
      let msg = `The gallery answered ${res.status}.`
      try { msg = ((await res.json()) as { message: string }).message } catch { /* keep default */ }
      throw Object.assign(new Error(msg), { status: res.status })
    }
    return { status: 'ok', data: await res.json() as GalleryResponse, etag: res.headers.get('ETag') }
  },
  getTrack: (id) => api<TrackDetail>(`/api/tracks/${id}`),
  async listNotes(id) {
    const all: NoteDto[] = []
    let cursor: string | null = null
    do {
      const page: NotesPage = await api<NotesPage>(`/api/tracks/${id}/notes?limit=200${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`)
      all.push(...page.notes); cursor = page.next
    } while (cursor)
    return all
  },
  postNote: (trackId, n) => api<NoteDto>(`/api/tracks/${trackId}/notes`, { json: n }),
  async patchTrack(id, editSeq, patch) { await api(`/api/tracks/${id}`, { method: 'PATCH', json: { editSeq, ...patch } }) },
  async restore(id, revId, editSeq) { await api(`/api/tracks/${id}/restore`, { json: { revId, editSeq } }) },
  async retry(revId) { await api(`/api/revisions/${revId}/retry`, { json: {} }) },
  async resolveCandidate(id, action, applyEdits, editSeq) { await api(`/api/tracks/${id}/candidate`, { json: { action, applyEdits, editSeq } }) },
  listenUrl: serverListen,
  originalUrl: serverOriginal,
  playable: (t) => t.phase === 'ready',
}

let current: Backend = serverBackend
export function setBackend(b: Backend) { current = b }
export function backend(): Backend { return current }
