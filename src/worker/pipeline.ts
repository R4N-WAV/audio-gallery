import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import type { Readable } from 'node:stream'
import { parseWav, MediaError, type WavInfo } from './wav.js'
import { runSandboxed, sanitize, type SandboxOptions } from './sandbox.js'
import { moovBeforeMdat } from './mp4.js'

export class TransientError extends Error { constructor(readonly code: string, message: string) { super(message) } }

export interface Limits { maxDurationSeconds: number; deadlineMs: number; sandbox: 'unshare' | 'none' }

export interface Validation {
  info: WavInfo
  decodedFrames: number
  peak: number
  warnings: string[]
}

let ffmpegVersion: string | null = null
export function ffmpegBuild(): string {
  if (!ffmpegVersion) {
    const out = execFileSync('ffmpeg', ['-hide_banner', '-version'], { encoding: 'utf8', env: { PATH: '/usr/local/bin:/usr/bin:/bin' } })
    ffmpegVersion = (out.split('\n')[0] ?? 'ffmpeg unknown').replace(/ Copyright.*$/, '')
  }
  return ffmpegVersion
}

function sb(cwd: string, l: Limits, signal: AbortSignal | undefined, extra: Partial<SandboxOptions> = {}): SandboxOptions {
  return { cwd, sandbox: l.sandbox, deadlineMs: l.deadlineMs, signal, ...extra }
}

function failIfKilled(r: { timedOut: boolean; aborted: boolean }) {
  if (r.aborted) throw new TransientError('aborted', 'Work was interrupted.')
  if (r.timedOut) throw new TransientError('timeout', 'Processing took longer than the configured deadline.')
}

interface ProbeStream { codec_type?: string; codec_name?: string; profile?: string; sample_rate?: string; channels?: number; duration?: string }

async function probe(dir: string, file: string, args: string[], l: Limits, signal?: AbortSignal): Promise<{ streams: ProbeStream[]; format?: { duration?: string } }> {
  let out = ''
  const r = await runSandboxed('ffprobe', [...args, file], sb(dir, l, signal, {
    onStdout: async (s: Readable) => { for await (const c of s) { if (out.length < 256 * 1024) out += (c as Buffer).toString('utf8') } },
  }))
  failIfKilled(r)
  if (r.code !== 0) throw new MediaError('undecodable', 'The audio could not be read by the decoder.')
  try { return JSON.parse(out) as { streams: ProbeStream[] } } catch { throw new MediaError('undecodable', 'The decoder returned no stream information.') }
}

/**
 * Independent full validation of a WAV in a private workspace (fixed name in.wav).
 * Structure is checked by our own parser; the decoder then decodes every frame to float32,
 * counting frames and rejecting non-finite samples as data arrives.
 */
export async function validateWav(dir: string, l: Limits, signal?: AbortSignal): Promise<Validation> {
  const info = await parseWav(path.join(dir, 'in.wav'), { maxDurationSeconds: l.maxDurationSeconds })
  const p = await probe(dir, 'in.wav', ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'wav', '-show_streams', '-show_format', '-of', 'json'], l, signal)
  const audio = p.streams.filter((s) => s.codec_type === 'audio')
  if (audio.length !== 1 || p.streams.length !== 1) throw new MediaError('unsupported_format', 'Expected exactly one audio stream.')
  const s = audio[0]!
  if (Number(s.sample_rate) !== info.sampleRate || s.channels !== info.channels) {
    throw new MediaError('corrupt', 'The decoder disagrees with the WAV header about rate or channels.')
  }
  const frameBytes = 4 * info.channels
  const maxFrames = Math.ceil(l.maxDurationSeconds * info.sampleRate) + 1
  let frames = 0, peak = 0, nonFinite = false, overrun = false
  let remainder = Buffer.alloc(0)
  const r = await runSandboxed('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file', '-f', 'wav', '-i', 'in.wav',
    '-map', '0:a:0', '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1'], sb(dir, l, signal, {
    onStdout: async (stream: Readable) => {
      for await (const c of stream) {
        let buf = remainder.length ? Buffer.concat([remainder, c as Buffer]) : (c as Buffer)
        const usable = buf.length - (buf.length % frameBytes)
        for (let i = 0; i < usable; i += 4) {
          const v = buf.readFloatLE(i)
          if (!Number.isFinite(v)) { nonFinite = true; break }
          const a = v < 0 ? -v : v
          if (a > peak) peak = a
        }
        frames += usable / frameBytes
        remainder = Buffer.from(buf.subarray(usable))
        buf = Buffer.alloc(0)
        if (nonFinite || frames > maxFrames) { overrun = frames > maxFrames; stream.destroy(); return }
      }
    },
  }))
  if (nonFinite) throw new MediaError('non_finite', 'The file contains invalid (NaN or infinite) float samples.')
  if (overrun) throw new MediaError('too_long', 'The decoded audio is longer than the allowed duration.')
  failIfKilled(r)
  if (r.code !== 0) throw new MediaError('undecodable', `The audio data could not be decoded. ${sanitize(r.stderr).slice(0, 200)}`.trim())
  if (remainder.length) throw new MediaError('partial_frame', 'The decoded audio ended with an incomplete frame.')
  if (frames !== info.frames) throw new MediaError('frame_mismatch', `Decoded ${frames} frames but the header declares ${info.frames}.`)
  const warnings: string[] = []
  if (peak > 1) warnings.push(`Peaks reach ${(20 * Math.log10(peak)).toFixed(1)} dBFS (over full scale). The original is kept untouched; the listening copy may distort at those peaks.`)
  return { info, decodedFrames: frames, peak, warnings }
}

export interface Recipe { key: string; codec: 'aac'; profile: 'LC'; bitrate: number; sampleRate: number; channels: number; ffmpeg: string; file: string }

/** 44.1/48 kHz kept; higher rates → 48 kHz; others → the family they divide into. */
export function outputRate(rate: number): number {
  if (rate === 44100 || rate === 48000) return rate
  if (rate > 48000) return 48000
  return 44100 % rate === 0 ? 44100 : 48000
}

export function recipeFor(info: Pick<WavInfo, 'sampleRate' | 'channels'>): Omit<Recipe, 'file' | 'ffmpeg'> {
  return { key: 'aac-v1', codec: 'aac', profile: 'LC', bitrate: info.channels === 1 ? 128_000 : 256_000, sampleRate: outputRate(info.sampleRate), channels: info.channels }
}

export function durationTolerance(outRate: number): number { return Math.max(0.05, (2 * 1024) / outRate) }

export interface EncodeResult { file: string; bytes: number; sha256: string; durationS: number }

/** Encode once, directly from the original, then independently verify the candidate. */
export async function encodeListening(dir: string, info: WavInfo, l: Limits, signal?: AbortSignal): Promise<EncodeResult & { recipe: Omit<Recipe, 'file'> }> {
  const recipe = { ...recipeFor(info), ffmpeg: ffmpegBuild() }
  const out = 'candidate.m4a'
  await fsp.rm(path.join(dir, out), { force: true })
  const r = await runSandboxed('ffmpeg', ['-nostdin', '-loglevel', 'error', '-n', '-xerror', '-protocol_whitelist', 'file', '-f', 'wav',
    '-i', 'in.wav', '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
    '-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', String(recipe.bitrate), '-ar', String(recipe.sampleRate),
    '-movflags', '+faststart', out], sb(dir, l, signal, { fileSizeBytes: 1024 ** 3 }))
  failIfKilled(r)
  if (r.code !== 0) throw new TransientError('encode_failed', `The listening copy could not be encoded. ${r.stderr.slice(0, 200)}`.trim())
  const file = path.join(dir, out)
  const v = await verifyListening(dir, out, info, recipe.sampleRate, l, signal)
  const sha256 = await hashFile(file)
  const bytes = (await fsp.stat(file)).size
  return { file, bytes, sha256, durationS: v, recipe }
}

export async function verifyListening(dir: string, name: string, info: Pick<WavInfo, 'channels' | 'frames' | 'sampleRate'>, outRate: number, l: Limits, signal?: AbortSignal): Promise<number> {
  let p
  try {
    p = await probe(dir, name, ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'stream=codec_type,profile,codec_name,duration,sample_rate,channels', '-show_entries', 'format=duration', '-of', 'json'], l, signal)
  } catch (e) {
    if (e instanceof MediaError) throw new TransientError('verify_failed', 'The listening copy could not be probed.')
    throw e
  }
  const s = p.streams
  if (s.length !== 1 || s[0]!.codec_type !== 'audio') throw new TransientError('verify_failed', 'Listening copy must contain exactly one audio stream.')
  const a = s[0]!
  if (a.codec_name !== 'aac' || a.profile !== 'LC') throw new TransientError('verify_failed', `Unexpected codec ${a.codec_name}/${a.profile}.`)
  if (Number(a.sample_rate) !== outRate || a.channels !== info.channels) throw new TransientError('verify_failed', 'Listening copy has the wrong rate or channel count.')
  const dur = Number(a.duration ?? p.format?.duration)
  const expected = info.frames / info.sampleRate
  if (!Number.isFinite(dur) || Math.abs(dur - expected) > durationTolerance(outRate)) {
    throw new TransientError('verify_failed', `Listening copy duration ${dur}s differs from source ${expected.toFixed(3)}s.`)
  }
  const d = await runSandboxed('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file', '-i', name, '-map', '0:a:0', '-f', 'null', '-'], sb(dir, l, signal))
  failIfKilled(d)
  if (d.code !== 0) throw new TransientError('verify_failed', 'Listening copy failed a full decode.')
  if (!(await moovBeforeMdat(path.join(dir, name)))) throw new TransientError('verify_failed', 'Listening copy is not progressive (moov after mdat).')
  return dur
}

export async function hashFile(p: string): Promise<string> {
  const h = crypto.createHash('sha256')
  for await (const c of fs.createReadStream(p)) h.update(c as Buffer)
  return h.digest('hex')
}
