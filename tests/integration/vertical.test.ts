import fs from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startServer, upload, fixture, sha256, type TestServer } from '../helpers.js'
import type { GalleryResponse, TrackDetail, TransferStatus } from '../../src/shared/dto.js'

let s: TestServer
beforeAll(async () => { s = await startServer() })
afterAll(async () => { await s.close() })

describe('studio → phone vertical path', () => {
  it.each([
    ['pcm16-44k1-mono.wav', 1, 44100], ['pcm24-48k-stereo.wav', 2, 48000], ['f32-96k-stereo.wav', 2, 48000],
    ['pcm24-extensible-stereo.wav', 2, 44100], ['f32-over-unity-cue.wav', 2, 48000], ['pcm24-192k-stereo.wav', 2, 48000],
    ['pcm24-88k2-stereo.wav', 2, 48000], ['pcm32-44k1-stereo.wav', 2, 44100], ['pcm16-22k05-mono.wav', 1, 44100],
    ['silence-transient.wav', 2, 48000],
  ])('%s: receipt, validation, listening copy, range and exact original', async (name, channels, outRate) => {
    const bytes = fs.readFileSync(fixture(name))
    const { finish } = await upload(s, fixture(name))
    expect(finish!.status).toBe(202)
    const fin = await finish!.json() as TransferStatus
    expect(fin.state).toBe('committed')
    const { trackId, revId } = fin.result!

    // Receipt is durable but not yet playable.
    let g = await (await s.req('/api/gallery')).json() as GalleryResponse
    expect(g.tracks.find((t) => t.id === trackId)!.phase).toBe('received')
    expect((await s.req(`/api/revisions/${revId}/listen`)).status).toBe(409)
    expect((await s.req(`/api/revisions/${revId}/original`)).status).toBe(409)

    await s.drain()
    g = await (await s.req('/api/gallery')).json() as GalleryResponse
    const t = g.tracks.find((x) => x.id === trackId)!
    expect(t.phase).toBe('ready')
    expect(t.channels).toBe(channels)
    expect(t.title).toBe(name.replace(/\.wav$/, ''))
    if (name.includes('over-unity')) expect(t.warnings.join(' ')).toMatch(/over full scale/)

    // Second, independent client: HEAD, full GET, range seek in the latter half.
    const head = await s.req(`/api/revisions/${revId}/listen`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('audio/mp4')
    const size = Number(head.headers.get('content-length'))
    const full = Buffer.from(await (await s.req(`/api/revisions/${revId}/listen`)).arrayBuffer())
    expect(full.length).toBe(size)
    const lo = Math.floor(size * 0.8)
    const part = await s.req(`/api/revisions/${revId}/listen`, { headers: { range: `bytes=${lo}-` } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe(`bytes ${lo}-${size - 1}/${size}`)
    expect(Buffer.from(await part.arrayBuffer()).equals(full.subarray(lo))).toBe(true)

    const detail = await (await s.req(`/api/tracks/${trackId}`)).json() as TrackDetail
    expect(detail.revisions[0]!.sha256).toBe(sha256(bytes))
    const orig = await s.req(`/api/revisions/${revId}/original`)
    expect(orig.headers.get('content-disposition')).toContain('attachment')
    expect(orig.headers.get('content-disposition')).toContain(name)
    expect(sha256(Buffer.from(await orig.arrayBuffer()))).toBe(sha256(bytes))

    const recipe = s.db.prepare('SELECT recipe FROM revision WHERE id=?').pluck().get(revId) as string
    expect(JSON.parse(recipe)).toMatchObject({ codec: 'aac', profile: 'LC', sampleRate: outRate, channels, bitrate: channels === 1 ? 128000 : 256000 })
  })
})
