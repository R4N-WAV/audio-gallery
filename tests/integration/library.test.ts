import crypto from 'node:crypto'
import fs from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startServer, upload, fixture, sha256, type TestServer } from '../helpers.js'
import type { GalleryResponse, NoteDto, NotesPage, TrackDetail, TrackSummary, TransferStatus } from '../../src/shared/dto.js'
import { claim, processJob } from '../../src/worker/jobs.js'

let s: TestServer
beforeAll(async () => { s = await startServer() })
afterAll(async () => { await s.close() })

async function newTrack(file = 'pcm24-48k-stereo.wav', name?: string) {
  const { finish } = await upload(s, fixture(file), { name })
  const st = await finish!.json() as TransferStatus
  await s.drain()
  return st.result!
}
const detail = async (id: string) => (await s.req(`/api/tracks/${id}`)).json() as Promise<TrackDetail>
const summary = async (id: string) => (await detail(id)).track
async function replace(trackId: string, file: string, baseSeq: number, patch: object = {}) {
  return upload(s, fixture(file), { intent: { kind: 'replace', trackId, baseSeq, patch } })
}

describe('metadata editing', () => {
  it('renames and redates with optimistic concurrency', async () => {
    const { trackId } = await newTrack()
    const t = await summary(trackId)
    const ok = await s.req(`/api/tracks/${trackId}`, { method: 'PATCH', json: { editSeq: t.editSeq, title: 'நிலா — Ærlig Mix 2', kind: 'beat', galleryMs: 1766265240000 } })
    expect(ok.status).toBe(200)
    const after = (await ok.json() as { track: TrackSummary }).track
    expect(after).toMatchObject({ title: 'நிலா — Ærlig Mix 2', kind: 'beat', galleryMs: 1766265240000, editSeq: t.editSeq + 1 })
    expect(after.addedMs).toBe(t.addedMs) // "Added" never changes
    const stale = await s.req(`/api/tracks/${trackId}`, { method: 'PATCH', json: { editSeq: t.editSeq, title: 'Phone rename' } })
    expect(stale.status).toBe(409)
    expect((await stale.json() as { track: TrackSummary }).track.title).toBe('நிலா — Ærlig Mix 2')
    expect((await s.req(`/api/tracks/${trackId}`, { method: 'PATCH', json: { editSeq: after.editSeq, sha256: 'x' } })).status).toBe(400)
  })
})

describe('notes', () => {
  it('posts idempotently, orders chronologically and survives replacement', async () => {
    const { trackId, revId } = await newTrack()
    const id = crypto.randomUUID()
    const body = 'Keep this second harmony'
    const a = await s.req(`/api/tracks/${trackId}/notes`, { json: { id, body, revisionId: revId } })
    expect(a.status).toBe(201)
    expect((await s.req(`/api/tracks/${trackId}/notes`, { json: { id, body, revisionId: revId } })).status).toBe(200)
    expect((await s.req(`/api/tracks/${trackId}/notes`, { json: { id, body: 'changed', revisionId: revId } })).status).toBe(409)
    await s.req(`/api/tracks/${trackId}/notes`, { json: { id: crypto.randomUUID(), body: 'second' } })
    const t = await summary(trackId)
    expect(t.noteCount).toBe(2)
    await replace(trackId, 'pcm16-44k1-mono.wav', t.editSeq)
    await s.drain()
    const page = await (await s.req(`/api/tracks/${trackId}/notes`)).json() as NotesPage
    expect(page.notes.map((n: NoteDto) => n.body)).toEqual([body, 'second'])
    expect(page.notes[0]!.revisionId).toBe(revId)
    expect((await summary(trackId)).currentRev).not.toBe(revId)
    // Notes do not bump the edit sequence.
    expect((await summary(trackId)).editSeq).toBe(t.editSeq + 1)
  })
  it('paginates', async () => {
    const { trackId } = await newTrack()
    for (let i = 0; i < 5; i++) await s.req(`/api/tracks/${trackId}/notes`, { json: { id: crypto.randomUUID(), body: `n${i}` } })
    const p1 = await (await s.req(`/api/tracks/${trackId}/notes?limit=3`)).json() as NotesPage
    const p2 = await (await s.req(`/api/tracks/${trackId}/notes?limit=3&after=${p1.next}`)).json() as NotesPage
    expect([...p1.notes, ...p2.notes].map((n) => n.body)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4'])
    expect(p2.next).toBeNull()
  })
})

describe('replacement, conflict, restore', () => {
  it('publishes a replacement with its staged edits together, keeping identity, date, notes and history', async () => {
    const { trackId, revId: a } = await newTrack('pcm24-48k-stereo.wav', 'Hook idea.wav')
    const t0 = await summary(trackId)
    const { finish } = await replace(trackId, 'f32-96k-stereo.wav', t0.editSeq, { title: 'Hook idea v2', kind: 'demo' })
    const b = (await finish!.json() as TransferStatus).result!.revId
    // While pending, the current song stays playable and unchanged.
    const pending = await summary(trackId)
    expect(pending).toMatchObject({ currentRev: a, title: 'Hook idea', phase: 'ready' })
    expect(pending.candidate).toMatchObject({ revId: b, phase: 'received' })
    expect((await s.req(`/api/revisions/${a}/listen`, { headers: { range: 'bytes=0-1' } })).status).toBe(206)
    // A second unfinished replacement is refused.
    const again = await replace(trackId, 'pcm16-44k1-mono.wav', t0.editSeq)
    expect(again.create.status).toBe(409)
    await s.drain()
    const t1 = await summary(trackId)
    expect(t1).toMatchObject({ currentRev: b, title: 'Hook idea v2', kind: 'demo', galleryMs: t0.galleryMs, addedMs: t0.addedMs, editSeq: t0.editSeq + 1, candidate: null })
    // The old revision remains immutable and addressable (revision pin).
    expect((await s.req(`/api/revisions/${a}/listen`, { method: 'HEAD' })).status).toBe(200)
    const d = await detail(trackId)
    expect(d.revisions.map((r) => r.id)).toEqual([b, a])
    // Restore A and compare its original hash.
    const r = await s.req(`/api/tracks/${trackId}/restore`, { json: { revId: a, editSeq: t1.editSeq } })
    expect(r.status).toBe(200)
    const t2 = await summary(trackId)
    expect(t2).toMatchObject({ currentRev: a, title: 'Hook idea v2', editSeq: t1.editSeq + 1 })
    const orig = Buffer.from(await (await s.req(`/api/revisions/${a}/original`)).arrayBuffer())
    expect(sha256(orig)).toBe(sha256(fs.readFileSync(fixture('pcm24-48k-stereo.wav'))))
    expect((await detail(trackId)).revisions.find((x) => x.id === a)!.restoredMs).not.toBeNull()
    expect((await s.req(`/api/tracks/${trackId}/restore`, { json: { revId: b, editSeq: t1.editSeq } })).status).toBe(409)
  })

  it('a rename on the phone during processing wins and the replacement becomes an explicit conflict', async () => {
    const { trackId, revId: a } = await newTrack()
    const t0 = await summary(trackId)
    const { finish } = await replace(trackId, 'pcm16-44k1-mono.wav', t0.editSeq, { title: 'Desktop title' })
    const b = (await finish!.json() as TransferStatus).result!.revId
    await s.req(`/api/tracks/${trackId}`, { method: 'PATCH', json: { editSeq: t0.editSeq, title: 'Phone title' } })
    await s.req(`/api/tracks/${trackId}/notes`, { json: { id: crypto.randomUUID(), body: 'mid-encode note' } })
    await s.drain()
    const t1 = await summary(trackId)
    expect(t1).toMatchObject({ currentRev: a, title: 'Phone title', noteCount: 1 })
    expect(t1.candidate).toMatchObject({ revId: b, phase: 'conflict' })
    const d = await detail(trackId)
    expect(d.candidatePatch).toEqual({ title: 'Desktop title' })
    // Explicit publish without re-applying the old edits keeps the phone rename.
    const pub = await s.req(`/api/tracks/${trackId}/candidate`, { json: { action: 'publish', applyEdits: false, editSeq: t1.editSeq } })
    expect(pub.status).toBe(200)
    expect(await summary(trackId)).toMatchObject({ currentRev: b, title: 'Phone title', candidate: null })
  })

  it('conflict can be dismissed and kept as a restorable version', async () => {
    const { trackId, revId: a } = await newTrack()
    const t0 = await summary(trackId)
    await replace(trackId, 'pcm16-44k1-mono.wav', t0.editSeq)
    await s.req(`/api/tracks/${trackId}`, { method: 'PATCH', json: { editSeq: t0.editSeq, kind: 'other' } })
    await s.drain()
    const t1 = await summary(trackId)
    const r = await s.req(`/api/tracks/${trackId}/candidate`, { json: { action: 'dismiss', editSeq: t1.editSeq } })
    expect(r.status).toBe(200)
    const d = await detail(trackId)
    expect(d.track).toMatchObject({ currentRev: a, candidate: null })
    expect(d.revisions.find((x) => x.id !== a)!.phase).toBe('ready')
  })

  it('a malformed replacement leaves title, date, comments and current revision intact', async () => {
    const { trackId, revId: a } = await newTrack()
    await s.req(`/api/tracks/${trackId}/notes`, { json: { id: crypto.randomUUID(), body: 'keep me' } })
    const t0 = await summary(trackId)
    const bad = await replace(trackId, 'truncated.wav', t0.editSeq, { title: 'Should not apply' })
    expect(bad.finish!.status).toBe(422)
    const nan = await replace(trackId, 'float-nan.wav', t0.editSeq, { title: 'Should not apply' })
    expect(nan.finish!.status).toBe(202)
    await s.drain()
    const t1 = await summary(trackId)
    expect(t1).toMatchObject({ currentRev: a, title: t0.title, galleryMs: t0.galleryMs, noteCount: 1, editSeq: t0.editSeq })
    expect(t1.candidate).toMatchObject({ phase: 'rejected', errorCode: 'non_finite' })
    // A new replacement supersedes the failed candidate.
    await replace(trackId, 'pcm16-44k1-mono.wav', t0.editSeq)
    await s.drain()
    expect((await summary(trackId)).currentRev).not.toBe(a)
  })

  it('a killed encoder recovers via lease expiry; exhausted retries expose Retry and keep the original downloadable', async () => {
    const { finish } = await upload(s, fixture('pcm24-48k-stereo.wav'), { name: 'Crashy.wav' })
    const { trackId, revId } = (await finish!.json() as TransferStatus).result!
    // Simulate a worker that died mid-job: claimed, lease then expires.
    const dead = claim(s.db)!
    expect(dead.rev_id).toBe(revId)
    expect(claim(s.db)).toBeNull() // no second active lease
    s.db.prepare('UPDATE job SET lease_until_ms=1 WHERE rev_id=?').run(revId)
    const fresh = claim(s.db)!
    expect(fresh.lease_id).not.toBe(dead.lease_id)
    // Late worker with the stale lease cannot publish anything.
    await processJob(s.ctx, dead)
    expect((await summary(trackId)).phase).toBe('received')
    // Fresh attempt fails three times (deadline too short), then exposes preview_failed.
    s.ctx.limits.deadlineMs = 1
    s.db.prepare("UPDATE revision SET phase='verified' WHERE id=?").run(revId)
    await processJob(s.ctx, fresh)
    // The dead worker's claim counted as attempt 1; keep going until attempts are exhausted.
    for (;;) { s.db.prepare('UPDATE job SET next_ms=0 WHERE rev_id=?').run(revId); const j = claim(s.db); if (!j) break; await processJob(s.ctx, j) }
    expect(s.db.prepare('SELECT attempts FROM job WHERE rev_id=?').pluck().get(revId)).toBe(3)
    const failed = await summary(trackId)
    expect(failed.phase).toBe('preview_failed')
    expect((await s.req(`/api/revisions/${revId}/original`, { method: 'HEAD' })).status).toBe(200)
    s.ctx.limits.deadlineMs = 60_000
    expect((await s.req(`/api/revisions/${revId}/retry`, { json: {} })).status).toBe(200)
    expect((await s.req(`/api/revisions/${revId}/retry`, { json: {} })).status).toBe(409)
    await s.drain()
    expect((await summary(trackId)).phase).toBe('ready')
  })
})

describe('gallery index', () => {
  it('returns a sequence ETag and 304 when unchanged, compressed when asked', async () => {
    const r = await s.req('/api/gallery', { headers: { 'accept-encoding': 'gzip' } })
    const etag = r.headers.get('etag')!
    const body = await r.json() as GalleryResponse
    expect(etag).toBe(`"g${body.seq}"`)
    expect(body.libraryZone).toBe('Europe/Oslo')
    expect(JSON.stringify(body)).not.toMatch(/sha256|originals\/|body/)
    expect((await s.req('/api/gallery', { headers: { 'if-none-match': etag } })).status).toBe(304)
  })
})
