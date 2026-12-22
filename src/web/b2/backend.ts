import { get as idbGet, set as idbSet } from 'idb-keyval'
import type { NoteDto, PatchFields, TrackDetail, TrackSummary } from '../../shared/dto'
import { ApiError, uuid } from '../api'
import type { Backend, GalleryFetch } from '../backend'
import { loadConfig, type StorageConfig } from './config'
import { S3Client, StorageError } from './s3'
import {
  deserialize, emptyState, eventKey, fold, keyTime, listStartAfter, nextEventTime, notesOf, revisionKeys, serialize, toDetail, toGallery,
  type GalleryEvent, type LibraryState, type StoredEvent,
} from './log'

const ZONE = 'Europe/Oslo'
const APP = 'Audio Gallery'
const SNAPSHOT_EVERY = 200

export class B2Backend implements Backend {
  readonly kind = 'b2' as const
  s3: S3Client | null = null
  state: LibraryState = emptyState()
  private loaded = false
  private syncing: Promise<boolean> | null = null
  private urls = new Map<string, { url: string; at: number }>()
  private lastSnapshotSeq = 0
  onEvent: ((e: GalleryEvent) => void) | null = null

  constructor(cfg: StorageConfig | null = loadConfig()) { if (cfg) this.s3 = new S3Client(cfg) }
  connect(cfg: StorageConfig) { this.s3 = new S3Client(cfg); this.state = emptyState(); this.loaded = false; this.urls.clear() }
  disconnect() { this.s3 = null; this.state = emptyState(); this.loaded = false; this.urls.clear() }
  private cacheKey() { return `ag.lib.${this.s3!.cfg.endpoint}/${this.s3!.cfg.bucket}` }

  /** Bring local state up to date: local cache → latest snapshot (fresh devices) → new events. */
  sync(): Promise<boolean> {
    this.syncing ??= this.doSync().finally(() => { this.syncing = null })
    return this.syncing
  }
  private async doSync(): Promise<boolean> {
    const s3 = this.s3!
    if (!this.loaded) {
      this.loaded = true
      try { const raw = await idbGet<string>(this.cacheKey()); if (raw) this.state = deserialize(raw) } catch { /* no cache */ }
      if (!this.state.lastKey) {
        const snaps = await s3.list('snapshots/', undefined, 1000)
        const last = snaps.objects[snaps.objects.length - 1]
        if (last) { try { this.state = deserialize(JSON.stringify(await s3.getJson(last.key))); this.lastSnapshotSeq = this.state.seq } catch { /* fall back to events */ } }
      }
    }
    const listed = await s3.listAll('events/', listStartAfter(this.state))
    const fresh = listed.filter((o) => o.key.endsWith('.json') && !this.state.seen.has(o.key))
    if (!fresh.length) return false
    const events: StoredEvent[] = []
    for (let i = 0; i < fresh.length; i += 6) {
      const batch = await Promise.all(fresh.slice(i, i + 6).map(async (o) => {
        try { return { key: o.key, at: keyTime(o.key), event: await s3.getJson<GalleryEvent>(o.key) } } catch { return null }
      }))
      for (const b of batch) if (b) events.push(b)
    }
    fold(this.state, events)
    for (const e of events) this.onEvent?.(e.event)
    await this.persist()
    if (this.state.seq - this.lastSnapshotSeq >= SNAPSHOT_EVERY) {
      this.lastSnapshotSeq = this.state.seq
      const at = keyTime(this.state.lastKey ?? '')
      void s3.putJson(`snapshots/${String(at).padStart(15, '0')}-${uuid()}.json`, JSON.parse(serialize(this.state))).catch(() => undefined)
    }
    return true
  }
  private async persist() { try { await idbSet(this.cacheKey(), serialize(this.state)) } catch { /* private mode */ } }

  /** Append one event: a new object key, so concurrent devices never overwrite each other. */
  async write(event: GalleryEvent): Promise<string> {
    const at = nextEventTime(this.state)
    const key = eventKey(at, uuid())
    await this.s3!.putJson(key, event)
    fold(this.state, [{ key, at, event }])
    await this.persist()
    return key
  }

  async fetchGallery(etag: string | null): Promise<GalleryFetch> {
    if (!this.s3) return { status: 'connect' }
    const changed = await this.sync()
    const tag = `"b${this.state.seq}"`
    if (!changed && etag === tag) return { status: 'not-modified' }
    return { status: 'ok', data: toGallery(this.state, APP, ZONE), etag: tag }
  }

  async getTrack(id: string): Promise<TrackDetail> {
    const d = toDetail(this.state, id)
    if (!d) throw new ApiError(404, { code: 'not_found', message: 'Track not found.', retryable: false, requestId: '' })
    return d
  }
  async listNotes(id: string) { return notesOf(this.state, id) }

  async postNote(trackId: string, n: { id: string; body: string; revisionId: string | null }): Promise<NoteDto> {
    await this.write({ type: 'note.added', noteId: n.id, trackId, revId: n.revisionId, body: n.body, createdMs: Date.now() })
    const saved = notesOf(this.state, trackId).find((x) => x.id === n.id)
    if (!saved) throw new ApiError(409, { code: 'conflict', message: 'The note could not be attached to this track.', retryable: false, requestId: '' })
    return saved
  }

  private stale(id: string): ApiError {
    return new ApiError(409, { code: 'stale_edit', message: 'This track was changed on another device.', retryable: false, requestId: '', track: toDetail(this.state, id)?.track })
  }
  /** Check against the newest state, write, then confirm the fold accepted it. */
  private async guarded(id: string, editSeq: number, event: GalleryEvent) {
    await this.sync()
    if (toDetail(this.state, id)?.track.editSeq !== editSeq) throw this.stale(id)
    const key = await this.write(event)
    await this.sync()
    if (this.state.rejectedEdits.has(key)) throw this.stale(id)
  }
  patchTrack(id: string, editSeq: number, patch: PatchFields) { return this.guarded(id, editSeq, { type: 'track.edited', trackId: id, baseSeq: editSeq, patch }) }
  restore(id: string, revId: string, editSeq: number) { return this.guarded(id, editSeq, { type: 'track.restored', trackId: id, revId, baseSeq: editSeq }) }
  resolveCandidate(id: string, action: 'publish' | 'dismiss', applyEdits: boolean, editSeq: number) {
    const c = toDetail(this.state, id)?.track.candidate
    if (!c) return Promise.reject(new ApiError(404, { code: 'not_found', message: 'There is no pending version.', retryable: false, requestId: '' }))
    return this.guarded(id, editSeq, { type: 'candidate.resolved', trackId: id, revId: c.revId, action, applyEdits, baseSeq: editSeq })
  }
  /** Record the deletion first (every device drops the track), then remove its audio from the bucket. */
  async deleteTrack(id: string) {
    const revs = [...this.state.revs.values()].filter((r) => r.trackId === id)
    const files = revs.flatMap((r) => [r.originalKey, ...(r.listenKey ? [r.listenKey] : [])])
    await this.write({ type: 'track.deleted', trackId: id })
    for (const r of revs) { this.urls.delete(`listen:${r.id}`); this.urls.delete(`original:${r.id}`) }
    await Promise.all(files.map((k) => this.s3!.delete(k).catch(() => undefined)))
  }
  /** Retry = prepare the listening copy on this device (needs a browser with an AAC encoder). */
  retryHandler: ((revId: string) => Promise<void>) | null = null
  async retry(revId: string) {
    if (!this.retryHandler) throw new ApiError(409, { code: 'not_eligible', message: 'Open the gallery on your computer to prepare this listening copy.', retryable: false, requestId: '' })
    await this.retryHandler(revId)
  }

  private signed(revId: string, kind: 'listen' | 'original'): string {
    const cacheKey = `${kind}:${revId}`
    const hit = this.urls.get(cacheKey)
    if (hit && Date.now() - hit.at < 5 * 3600_000) return hit.url
    const k = revisionKeys(this.state, revId)
    if (!k || !this.s3) return 'about:blank'
    const url = kind === 'listen'
      ? this.s3.signedUrl(k.listen ?? k.original, { contentType: k.listen ? 'audio/mp4' : 'audio/wav' })
      : this.s3.signedUrl(k.original, { downloadName: k.sourceName, contentType: 'audio/wav' })
    this.urls.set(cacheKey, { url, at: Date.now() })
    return url
  }
  listenUrl(revId: string) { return this.signed(revId, 'listen') }
  originalUrl(revId: string) { return this.signed(revId, 'original') }
  /** The original WAV streams with seeking even before the listening copy exists. */
  playable(t: TrackSummary) { return ['ready', 'verified', 'preview_failed'].includes(t.phase) }
}

export function describeStorageError(e: unknown): string {
  if (e instanceof StorageError) return e.message
  return (e as Error).message || 'Storage could not be reached.'
}
