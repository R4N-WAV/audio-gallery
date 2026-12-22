import { describe, expect, it } from 'vitest'
import { deserialize, emptyState, eventKey, fold, listStartAfter, nextEventTime, notesOf, serialize, toDetail, toGallery, type GalleryEvent, type StoredEvent } from '../../src/web/b2/log.js'

let t = 1_766_000_000_000
const ev = (event: GalleryEvent, id = crypto.randomUUID()): StoredEvent => { t += 1000; return { key: eventKey(t, id), at: t, event } }
const save = (trackId: string, revId: string, extra: Partial<Extract<GalleryEvent, { type: 'upload.saved' }>> = {}): StoredEvent => ev({
  type: 'upload.saved', trackId, revId, sourceName: `${revId}.wav`, bytes: 10, sha256: 'a'.repeat(64), format: 'wav', sampleRate: 48000, channels: 2,
  frames: 48000, durationMs: 1000, warnings: [], originalKey: `originals/${revId}/source.wav`,
  newTrack: { title: 'Hook', galleryMs: t, addedMs: t }, replace: null, ...extra })
const listen = (revId: string) => ev({ type: 'revision.listen', revId, key: `listen/${revId}/aac-v1.m4a`, bytes: 5, recipe: 'aac-v1' })

describe('event log fold', () => {
  it('is saved before ready, then ready with a listening copy', () => {
    const s = fold(emptyState(), [save('T', 'A')])
    expect(toGallery(s, 'G', 'Europe/Oslo').tracks[0]).toMatchObject({ phase: 'verified', editSeq: 1 })
    fold(s, [listen('A')])
    expect(toGallery(s, 'G', 'Europe/Oslo').tracks[0]!.phase).toBe('ready')
  })

  it('publishes a replacement with its staged edits only when ready, keeping notes and date', () => {
    const s = fold(emptyState(), [save('T', 'A'), listen('A'), ev({ type: 'note.added', noteId: 'n1', trackId: 'T', revId: 'A', body: 'keep', createdMs: 1 })])
    const date = toDetail(s, 'T')!.track.galleryMs
    fold(s, [save('T', 'B', { newTrack: null, replace: { baseSeq: 1, patch: { title: 'Hook v2' } } })])
    expect(toDetail(s, 'T')!.track).toMatchObject({ currentRev: 'A', title: 'Hook', candidate: { revId: 'B', phase: 'verified' } })
    fold(s, [listen('B')])
    expect(toDetail(s, 'T')!.track).toMatchObject({ currentRev: 'B', title: 'Hook v2', editSeq: 2, galleryMs: date, noteCount: 1, candidate: null })
    expect(toDetail(s, 'T')!.revisions.map((r) => r.id)).toEqual(['B', 'A'])
  })

  it('a rename elsewhere during preparation wins; the replacement becomes a conflict; publish keeps the rename', () => {
    const s = fold(emptyState(), [save('T', 'A'), listen('A'), save('T', 'B', { newTrack: null, replace: { baseSeq: 1, patch: { title: 'Desk' } } }),
      ev({ type: 'track.edited', trackId: 'T', baseSeq: 1, patch: { title: 'Phone' } }), listen('B')])
    const d = toDetail(s, 'T')!
    expect(d.track).toMatchObject({ currentRev: 'A', title: 'Phone', candidate: { phase: 'conflict' } })
    expect(d.candidatePatch).toEqual({ title: 'Desk' })
    fold(s, [ev({ type: 'candidate.resolved', trackId: 'T', revId: 'B', action: 'publish', applyEdits: false, baseSeq: 2 })])
    expect(toDetail(s, 'T')!.track).toMatchObject({ currentRev: 'B', title: 'Phone', editSeq: 3, candidate: null })
  })

  it('stale edits and restores are rejected, not silently applied', () => {
    const s = fold(emptyState(), [save('T', 'A'), listen('A')])
    const stale = ev({ type: 'track.edited', trackId: 'T', baseSeq: 9, patch: { title: 'X' } })
    fold(s, [stale])
    expect(s.rejectedEdits.has(stale.key)).toBe(true)
    expect(toDetail(s, 'T')!.track.title).toBe('Hook')
  })

  it('restores a previous ready version and records when', () => {
    const s = fold(emptyState(), [save('T', 'A'), listen('A'), save('T', 'B', { newTrack: null, replace: { baseSeq: 1, patch: {} } }), listen('B'),
      ev({ type: 'track.restored', trackId: 'T', revId: 'A', baseSeq: 2 })])
    const d = toDetail(s, 'T')!
    expect(d.track.currentRev).toBe('A')
    expect(d.revisions.find((r) => r.id === 'A')!.restoredMs).not.toBeNull()
  })

  it('a failed listening copy leaves the original safe and the candidate dismissible', () => {
    const s = fold(emptyState(), [save('T', 'A'), listen('A'), save('T', 'B', { newTrack: null, replace: { baseSeq: 1, patch: {} } }),
      ev({ type: 'revision.failed', revId: 'B', code: 'no_encoder', message: 'later' })])
    expect(toDetail(s, 'T')!.track.candidate).toMatchObject({ phase: 'preview_failed', errorMessage: 'later' })
    fold(s, [ev({ type: 'candidate.resolved', trackId: 'T', revId: 'B', action: 'dismiss', applyEdits: false, baseSeq: 1 })])
    expect(toDetail(s, 'T')!.track).toMatchObject({ currentRev: 'A', candidate: null })
  })

  it('a comment from a device whose clock is behind still lands (held until its upload is seen)', () => {
    const n = ev({ type: 'note.added', noteId: 'n', trackId: 'T', revId: null, body: 'b', createdMs: 2 }) // earlier key
    const a = save('T', 'A')
    const s = fold(emptyState(), [n, a])
    expect(notesOf(s, 'T').map((x) => x.body)).toEqual(['b'])
    expect(s.pending).toHaveLength(0)
  })

  it('applies each event once, even when overlapping lists repeat it or it arrives late', () => {
    const a = save('T', 'A')
    const n = ev({ type: 'note.added', noteId: 'n', trackId: 'T', revId: null, body: 'b', createdMs: 2 })
    const s = fold(emptyState(), [a, n])
    const before = s.seq
    fold(s, [a, n, { ...n }])
    expect(s.seq).toBe(before)
    expect(notesOf(s, 'T')).toHaveLength(1)
    // An event written later with an older key (lagging clock) is still applied when it is listed.
    const late = { key: eventKey(1, 'zzz'), at: 1, event: { type: 'note.added', noteId: 'late', trackId: 'T', revId: null, body: 'late', createdMs: 3 } as GalleryEvent }
    fold(s, [late])
    expect(notesOf(s, 'T').map((x) => x.id)).toContain('late')
  })

  it('stamps new events after everything seen and re-lists an overlap window', () => {
    const s = fold(emptyState(), [save('T', 'A')])
    const last = Number(s.lastKey!.slice(7, 22))
    expect(nextEventTime(s, last - 60_000)).toBe(last + 1)
    expect(listStartAfter(s)).toBe(`events/${String(last - 15 * 60_000).padStart(15, '0')}`)
  })

  it('round-trips through a local snapshot', () => {
    const s = fold(emptyState(), [save('T', 'A'), listen('A')])
    const r = deserialize(serialize(s))
    expect(toGallery(r, 'G', 'Z')).toEqual(toGallery(s, 'G', 'Z'))
    expect(r.lastKey).toBe(s.lastKey)
  })
})

describe('delete', () => {
  it('removes the track with its versions and notes, and ignores later or late events about it', () => {
    const s = fold(emptyState(), [save('T', 'A'), listen('A'), save('U', 'X')])
    fold(s, [ev({ type: 'track.deleted', trackId: 'T' })])
    expect(toGallery(s, 'G', 'Z').tracks.map((t) => t.id)).toEqual(['U'])
    expect(s.revs.has('A')).toBe(false)
    fold(s, [ev({ type: 'note.added', noteId: 'n', trackId: 'T', revId: null, body: 'late', createdMs: 1 })])
    expect(toDetail(s, 'T')).toBeNull()
    expect(s.pending).toHaveLength(0)
    expect(deserialize(serialize(s)).deleted.has('T')).toBe(true)
  })
})
