#!/usr/bin/env node
// Generates test audio locally (sine tones and crafted edge cases). Never commit real music.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const FIXTURE_DIR = path.join(ROOT, 'tests', 'fixtures', 'generated')

function ff(args) { execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args], { stdio: 'inherit' }) }
function tone({ name, rate, channels, codec, seconds = 4, freq = 997, volume = 1, extra = [] }) {
  const out = path.join(FIXTURE_DIR, name)
  ff(['-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=${rate}:duration=${seconds}`,
    '-af', `volume=${volume}`, '-ac', String(channels), '-c:a', codec, ...extra, out])
  return out
}

/** Build a RIFF/WAVE by hand: fmt (optionally extensible), extra chunks, data. */
export function craftWav({ rate = 48000, channels = 2, bits = 24, tag = 1, extensible = false, data, pre = [], post = [], dataSize }) {
  const blockAlign = channels * bits / 8
  let fmt
  if (extensible) {
    fmt = Buffer.alloc(40)
    fmt.writeUInt16LE(0xfffe, 0); fmt.writeUInt16LE(channels, 2); fmt.writeUInt32LE(rate, 4)
    fmt.writeUInt32LE(rate * blockAlign, 8); fmt.writeUInt16LE(blockAlign, 12); fmt.writeUInt16LE(bits, 14)
    fmt.writeUInt16LE(22, 16); fmt.writeUInt16LE(bits, 18); fmt.writeUInt32LE(channels === 2 ? 3 : 4, 20)
    fmt.writeUInt16LE(tag, 24)
    Buffer.from([0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71]).copy(fmt, 26)
  } else {
    fmt = Buffer.alloc(16)
    fmt.writeUInt16LE(tag, 0); fmt.writeUInt16LE(channels, 2); fmt.writeUInt32LE(rate, 4)
    fmt.writeUInt32LE(rate * blockAlign, 8); fmt.writeUInt16LE(blockAlign, 12); fmt.writeUInt16LE(bits, 14)
  }
  const chunk = (id, body) => {
    const h = Buffer.alloc(8); h.write(id, 0, 'latin1'); h.writeUInt32LE(id === 'data' && dataSize !== undefined ? dataSize : body.length, 4)
    return Buffer.concat([h, body, body.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)])
  }
  const body = Buffer.concat([chunk('fmt ', fmt), ...pre.map(([id, b]) => chunk(id, b)), chunk('data', data), ...post.map(([id, b]) => chunk(id, b))])
  const head = Buffer.alloc(12); head.write('RIFF', 0); head.writeUInt32LE(body.length + 4, 4); head.write('WAVE', 8)
  return Buffer.concat([head, body])
}

function sineFloat(rate, channels, seconds, amp = 0.5) {
  const frames = Math.round(rate * seconds), buf = Buffer.alloc(frames * channels * 4)
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) buf.writeFloatLE(amp * Math.sin(2 * Math.PI * 440 * i / rate) * (c ? -1 : 1), (i * channels + c) * 4)
  return buf
}
function sine24(rate, channels, seconds) {
  const frames = Math.round(rate * seconds), buf = Buffer.alloc(frames * channels * 3)
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) buf.writeIntLE(Math.round(0x3fffff * Math.sin(2 * Math.PI * 220 * i / rate)), (i * channels + c) * 3, 3)
  return buf
}

export function makeFixtures() {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true })
  const f = (n) => path.join(FIXTURE_DIR, n)
  tone({ name: 'pcm16-44k1-mono.wav', rate: 44100, channels: 1, codec: 'pcm_s16le' })
  tone({ name: 'pcm24-48k-stereo.wav', rate: 48000, channels: 2, codec: 'pcm_s24le' })
  tone({ name: 'f32-96k-stereo.wav', rate: 96000, channels: 2, codec: 'pcm_f32le' })
  tone({ name: 'pcm24-88k2-stereo.wav', rate: 88200, channels: 2, codec: 'pcm_s24le', seconds: 2 })
  tone({ name: 'pcm24-192k-stereo.wav', rate: 192000, channels: 2, codec: 'pcm_s24le', seconds: 2 })
  tone({ name: 'pcm32-44k1-stereo.wav', rate: 44100, channels: 2, codec: 'pcm_s32le', seconds: 2 })
  tone({ name: 'pcm16-22k05-mono.wav', rate: 22050, channels: 1, codec: 'pcm_s16le', seconds: 2 })
  tone({ name: 'long-60s-48k-stereo.wav', rate: 48000, channels: 2, codec: 'pcm_s16le', seconds: 60, freq: 330 })
  tone({ name: 'six-channel.wav', rate: 48000, channels: 6, codec: 'pcm_s16le', seconds: 1 })
  tone({ name: 'rf64.wav', rate: 48000, channels: 2, codec: 'pcm_s16le', seconds: 1, extra: ['-rf64', 'always'] })
  // Float over unity (+12 dB peaks), phase-inverted stereo, with LIST, cue and an odd JUNK chunk before data.
  fs.writeFileSync(f('f32-over-unity-cue.wav'), craftWav({ rate: 48000, channels: 2, bits: 32, tag: 3, extensible: true,
    data: sineFloat(48000, 2, 3, 4.0),
    pre: [['LIST', Buffer.concat([Buffer.from('INFOINAM'), Buffer.from([6, 0, 0, 0]), Buffer.from('Hook\0\0')])], ['JUNK', Buffer.alloc(27)],
      ['cue ', Buffer.concat([Buffer.from([1, 0, 0, 0]), Buffer.alloc(24)])], ['bext', Buffer.alloc(602)]],
    post: [['LIST', Buffer.from('adtl')]] }))
  fs.writeFileSync(f('pcm24-extensible-stereo.wav'), craftWav({ rate: 44100, channels: 2, bits: 24, tag: 1, extensible: true, data: sine24(44100, 2, 2) }))
  // Long silence with one sparse transient.
  const silent = Buffer.alloc(48000 * 2 * 3 * 5); silent.writeIntLE(0x7fffff, 48000 * 6 * 2, 3)
  fs.writeFileSync(f('silence-transient.wav'), craftWav({ rate: 48000, channels: 2, bits: 24, data: silent }))
  const nan = sineFloat(48000, 1, 1); nan.writeFloatLE(NaN, 4000)
  fs.writeFileSync(f('float-nan.wav'), craftWav({ rate: 48000, channels: 1, bits: 32, tag: 3, data: nan }))
  const good = fs.readFileSync(f('pcm24-48k-stereo.wav'))
  fs.writeFileSync(f('truncated.wav'), good.subarray(0, Math.floor(good.length * 0.6)))
  fs.writeFileSync(f('empty.wav'), Buffer.alloc(0))
  fs.writeFileSync(f('not-audio.wav'), Buffer.from('This is a text file that only pretends to be a WAV.\n'.repeat(50)))
  fs.writeFileSync(f('zero-data.wav'), craftWav({ rate: 48000, channels: 2, bits: 16, data: Buffer.alloc(0) }))
  // Streaming writers: placeholder data size (0xFFFFFFFF / 0) with the audio running to end of file, last frame cut.
  fs.writeFileSync(f('streaming-ffff.wav'), craftWav({ rate: 48000, channels: 2, bits: 16, data: Buffer.concat([Buffer.alloc(48000 * 4 * 2, 1), Buffer.alloc(2)]), dataSize: 0xffffffff }))
  fs.writeFileSync(f('streaming-zero.wav'), craftWav({ rate: 44100, channels: 1, bits: 16, data: Buffer.alloc(44100 * 2, 2), dataSize: 0 }))
  // Broadcast WAV with an origination date/time in its bext chunk.
  const bext = Buffer.alloc(602); bext.write('2025-11-03', 320, 'latin1'); bext.write('01:13:42', 330, 'latin1')
  fs.writeFileSync(f('bext-dated.wav'), craftWav({ rate: 48000, channels: 2, bits: 24, data: sine24(48000, 2, 1), pre: [['bext', bext]] }))
  fs.writeFileSync(f('partial-frame.wav'), craftWav({ rate: 48000, channels: 2, bits: 24, data: Buffer.alloc(6 * 1000 + 4) }))
  return FIXTURE_DIR
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(`Fixtures written to ${makeFixtures()}`)
}
