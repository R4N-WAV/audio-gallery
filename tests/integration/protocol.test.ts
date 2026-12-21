import crypto from 'node:crypto'
import fs from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startServer, upload, fixture, sha256, type TestServer } from '../helpers.js'
import type { GalleryResponse, TransferStatus } from '../../src/shared/dto.js'

let s: TestServer
beforeAll(async () => { s = await startServer() })
afterAll(async () => { await s.close() })
const C = 256 * 1024

async function create(size: number, name = 'x.wav', key = crypto.randomUUID(), intent: unknown = { kind: 'new' }) {
  return s.req('/api/transfers', { json: { requestKey: key, filename: name, size, lastModified: 1, intent } })
}
async function put(id: string, i: number, body: Buffer, digest = sha256(body)) {
  return s.req(`/api/transfers/${id}/chunks/${i}`, { method: 'PUT', body: new Uint8Array(body), headers: { 'content-type': 'application/octet-stream', 'x-chunk-offset': String(i * C), 'x-chunk-sha256': digest } })
}

describe('sequential upload protocol', () => {
  it.each([C - 1, C, C + 1])('accepts exactly %i bytes as chunks', async (n) => {
    const data = crypto.randomBytes(n)
    const st = await (await create(n)).json() as TransferStatus
    expect(st.chunkBytes).toBe(C)
    for (let i = 0; i * C < n; i++) expect((await put(st.id, i, data.subarray(i * C, (i + 1) * C))).status).toBe(200)
    const g = await (await s.req(`/api/transfers/${st.id}`)).json() as TransferStatus
    expect(g.offset).toBe(n)
    expect(g.chunks.length).toBe(Math.ceil(n / C))
    // Random bytes are not a WAV: receipt validation rejects with a visible reason.
    const fin = await s.req(`/api/transfers/${st.id}/finish`, { json: { sha256: sha256(data) } })
    expect(fin.status).toBe(422)
    expect((await fin.json() as { message: string }).message).toMatch(/not a WAV/)
  })

  it('is idempotent per request key and refuses a reused key with another intent', async () => {
    const key = crypto.randomUUID()
    const a = await create(100, 'a.wav', key), b = await create(100, 'a.wav', key)
    expect(a.status).toBe(201); expect(b.status).toBe(200)
    expect((await a.json() as TransferStatus).id).toBe((await b.json() as TransferStatus).id)
    expect((await create(101, 'a.wav', key)).status).toBe(409)
  })

  it('handles duplicates, gaps, wrong sizes and wrong digests', async () => {
    const data = crypto.randomBytes(C * 2 + 10)
    const st = await (await create(data.length)).json() as TransferStatus
    const c0 = data.subarray(0, C)
    expect((await put(st.id, 1, data.subarray(C, 2 * C))).status).toBe(409) // gap
    expect((await put(st.id, 0, c0, sha256(Buffer.from('x')))).status).toBe(409) // bad digest
    expect((await put(st.id, 0, c0.subarray(1))).status).toBe(400) // short
    const ok = await put(st.id, 0, c0)
    expect(await ok.json()).toEqual({ offset: C })
    const dup = await put(st.id, 0, c0) // lost acknowledgment retried
    expect(dup.status).toBe(200); expect(await dup.json()).toEqual({ offset: C })
    const changed = Buffer.from(c0); changed[0]! ^= 1
    const bad = await put(st.id, 0, changed)
    expect(bad.status).toBe(409)
    expect((await bad.json() as { offset: number }).offset).toBe(C)
    expect((await s.req(`/api/transfers/${st.id}/finish`, { json: {} })).status).toBe(409) // incomplete
  })

  it('finish is idempotent after a lost acknowledgment and never creates a second track', async () => {
    const { status, finish } = await upload(s, fixture('pcm16-44k1-mono.wav'), { name: 'Lost ack.wav' })
    const first = await finish!.json() as TransferStatus
    const again = await s.req(`/api/transfers/${status!.id}/finish`, { json: {} })
    expect(again.status).toBe(202)
    expect((await again.json() as TransferStatus).result).toEqual(first.result)
    const g = await (await s.req('/api/gallery')).json() as GalleryResponse
    expect(g.tracks.filter((t) => t.title === 'Lost ack').length).toBe(1)
  })

  it('rejects a whole-file digest that differs from the assembled bytes', async () => {
    const data = fs.readFileSync(fixture('pcm16-44k1-mono.wav'))
    const st = await (await create(data.length, 'digest.wav')).json() as TransferStatus
    for (let i = 0; i * C < data.length; i++) await put(st.id, i, data.subarray(i * C, (i + 1) * C))
    const fin = await s.req(`/api/transfers/${st.id}/finish`, { json: { sha256: sha256(Buffer.from('other')) } })
    expect(fin.status).toBe(422)
    expect((await fin.json() as { code: string }).code).toBe('digest_mismatch')
  })

  it('cancels only uncommitted transfers', async () => {
    const st = await (await create(500)).json() as TransferStatus
    expect((await s.req(`/api/transfers/${st.id}`, { method: 'DELETE' })).status).toBe(204)
    expect((await put(st.id, 0, crypto.randomBytes(500))).status).toBe(409)
    const { status } = await upload(s, fixture('pcm16-44k1-mono.wav'))
    expect((await s.req(`/api/transfers/${status!.id}`, { method: 'DELETE' })).status).toBe(409)
  })

  it('expires idle partials with 410', async () => {
    const st = await (await create(500)).json() as TransferStatus
    s.db.prepare('UPDATE transfer SET expires_ms=1 WHERE id=?').run(st.id)
    expect((await s.req(`/api/transfers/${st.id}`)).status).toBe(410)
    expect(fs.existsSync(`${s.root}/staging/${st.id}`)).toBe(false)
  })

  it('refuses unsupported, empty and oversize files before any bytes', async () => {
    expect((await create(100, 'song.mp3')).status).toBe(415)
    const zero = await s.req('/api/transfers', { json: { requestKey: crypto.randomUUID(), filename: 'z.wav', size: 0, lastModified: 1, intent: { kind: 'new' } } })
    expect(zero.status).toBe(422)
    expect((await create(s.cfg.maxSourceBytes + 1)).status).toBe(413)
  })

  it('reserves capacity and reports 507 when disk is short, leaving tracks playable', async () => {
    const before = s.cfg.minFreeBytes
    s.cfg.minFreeBytes = Number.MAX_SAFE_INTEGER / 4
    const r = await create(1000)
    expect(r.status).toBe(507)
    expect((await r.json() as { retryable: boolean }).retryable).toBe(true)
    s.cfg.minFreeBytes = before
    expect((await s.req('/api/gallery')).status).toBe(200)
  })
})

describe('mixed batch and media rejection', () => {
  it('keeps results independent; invalid files never appear as music', async () => {
    const names = ['pcm24-48k-stereo.wav', 'truncated.wav', 'not-audio.wav', 'six-channel.wav', 'float-nan.wav']
    const results = await Promise.all(names.map((n) => upload(s, fixture(n), { name: `Batch ${n}` })))
    const codes = results.map((r) => r.finish!.status)
    expect(codes).toEqual([202, 422, 422, 422, 202]) // NaN floats pass structure; caught by full decode
    await s.drain()
    const g = await (await s.req('/api/gallery')).json() as GalleryResponse
    const titles = g.tracks.map((t) => t.title)
    expect(titles).toContain('Batch pcm24-48k-stereo')
    expect(titles).not.toContain('Batch float-nan')
    const rej = g.rejected.find((r) => r.sourceName === 'Batch float-nan.wav')!
    expect(rej.errorCode).toBe('non_finite')
    const transfer = await (await s.req(`/api/transfers/${results[3]!.status!.id}`)).json() as TransferStatus
    expect(transfer.state).toBe('rejected')
    expect(transfer.reason!.message).toMatch(/6 channels/)
    expect((await s.req(`/api/revisions/${rej.revId}/original`)).status).toBe(409)
  })

  it('accepts two different bounces with the same filename as separate tracks', async () => {
    await upload(s, fixture('pcm16-44k1-mono.wav'), { name: 'Same name.wav' })
    await upload(s, fixture('pcm24-48k-stereo.wav'), { name: 'Same name.wav' })
    const g = await (await s.req('/api/gallery')).json() as GalleryResponse
    const same = g.tracks.filter((t) => t.title === 'Same name')
    expect(same.length).toBe(2)
    expect(new Set(same.map((t) => t.id)).size).toBe(2)
  })
})
