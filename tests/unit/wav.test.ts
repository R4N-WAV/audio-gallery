import { describe, expect, it } from 'vitest'
import { parseWav, MediaError } from '../../src/worker/wav.js'
import { outputRate, durationTolerance } from '../../src/worker/pipeline.js'
import { fixture } from '../helpers.js'

const L = { maxDurationSeconds: 3600 }
describe('RIFF/WAVE parser', () => {
  it('reads canonical and extensible headers', async () => {
    const a = await parseWav(fixture('pcm24-48k-stereo.wav'), L)
    expect(a).toMatchObject({ codec: 'pcm_s24le', sampleRate: 48000, channels: 2, frames: 192000, durationMs: 4000 })
    const b = await parseWav(fixture('pcm24-extensible-stereo.wav'), L)
    expect(b).toMatchObject({ codec: 'pcm_s24le', extensible: true, sampleRate: 44100 })
  })
  it('skips LIST, JUNK (odd, padded), cue and bext before data', async () => {
    const w = await parseWav(fixture('f32-over-unity-cue.wav'), L)
    expect(w.codec).toBe('pcm_f32le')
    expect(w.chunks).toEqual(['fmt ', 'LIST', 'JUNK', 'cue ', 'bext', 'data', 'LIST'])
    expect(w.frames).toBe(144000)
  })
  it.each([
    ['empty.wav', 'empty'], ['not-audio.wav', 'not_wav'], ['truncated.wav', 'truncated'], ['six-channel.wav', 'multichannel'],
    ['rf64.wav', 'rf64_unsupported'], ['zero-data.wav', 'empty'], ['partial-frame.wav', 'partial_frame'],
  ])('rejects %s as %s', async (name, code) => {
    await expect(parseWav(fixture(name), L)).rejects.toSatisfy((e: unknown) => e instanceof MediaError && e.code === code)
  })
  it('accepts streaming headers (placeholder size) using the audio actually present', async () => {
    const a = await parseWav(fixture('streaming-ffff.wav'), L)
    expect(a).toMatchObject({ streamingHeader: true, frames: 96000, durationMs: 2000 })
    const b = await parseWav(fixture('streaming-zero.wav'), L)
    expect(b).toMatchObject({ streamingHeader: true, frames: 44100, channels: 1 })
  })
  it('explains a genuinely cut-short file with numbers', async () => {
    await expect(parseWav(fixture('truncated.wav'), L)).rejects.toThrow(/header says 1\.2 MB of audio, but only 0\.7 MB is there/)
  })
  it('enforces the duration cap', async () => {
    await expect(parseWav(fixture('long-60s-48k-stereo.wav'), { maxDurationSeconds: 30 })).rejects.toMatchObject({ code: 'too_long' })
  })
})

describe('listening recipe policy', () => {
  it('maps rates', () => {
    expect([44100, 48000, 88200, 96000, 192000, 22050, 32000, 8000].map(outputRate)).toEqual([44100, 48000, 48000, 48000, 48000, 44100, 48000, 48000])
    expect(durationTolerance(48000)).toBe(0.05)
    expect(durationTolerance(8000)).toBeCloseTo(0.256)
  })
})
