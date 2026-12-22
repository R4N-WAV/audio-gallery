/**
 * Listening copy made in the browser: AAC-LC in MP4 (faststart), 256 kb/s stereo / 128 kb/s mono,
 * 44.1/48 kHz kept, higher rates to 48 kHz. Uses the platform encoder through WebCodecs where the
 * browser ships AAC encoding, and a bundled WebAssembly encoder (loaded only when needed) elsewhere.
 */
import type { WavInfo } from '../../shared/wavparse'

export function listenRate(rate: number): number {
  if (rate === 44100 || rate === 48000) return rate
  if (rate > 48000) return 48000
  return 44100 % rate === 0 ? 44100 : 48000
}

export async function canMakeListeningCopy(info: Pick<WavInfo, 'channels' | 'sampleRate'>): Promise<boolean> {
  try {
    const { canEncodeAudio } = await import('mediabunny')
    const can = () => canEncodeAudio('aac', { numberOfChannels: info.channels, sampleRate: listenRate(info.sampleRate), bitrate: info.channels === 1 ? 128_000 : 256_000 })
    if (await can().catch(() => false)) return true
    ;(await import('@mediabunny/aac-encoder')).registerAacEncoder()
    return await can()
  } catch { return false }
}

export async function makeListeningCopy(file: Blob, info: Pick<WavInfo, 'channels' | 'sampleRate' | 'frames'>, onProgress?: (f: number) => void): Promise<Blob> {
  const { Input, ALL_FORMATS, BlobSource, Output, Mp4OutputFormat, BufferTarget, Conversion } = await import('mediabunny')
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
  const target = new BufferTarget()
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target })
  const conversion = await Conversion.init({
    input, output, showWarnings: false,
    audio: { codec: 'aac', bitrate: info.channels === 1 ? 128_000 : 256_000, sampleRate: listenRate(info.sampleRate), numberOfChannels: info.channels, forceTranscode: true },
  } as never)
  if (!conversion.isValid) throw new Error('This browser cannot encode the listening copy.')
  if (onProgress) conversion.onProgress = (p: number) => onProgress(p)
  await conversion.execute()
  if (!target.buffer) throw new Error('The listening copy came out empty.')
  // Sanity: duration must match the source within the AAC framing tolerance.
  const check = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([target.buffer])) })
  const dur = await check.computeDuration()
  const expected = info.frames / info.sampleRate
  if (Math.abs(dur - expected) > Math.max(0.05, 2048 / listenRate(info.sampleRate))) throw new Error(`Listening copy is ${dur.toFixed(2)} s; source is ${expected.toFixed(2)} s.`)
  return new Blob([target.buffer], { type: 'audio/mp4' })
}
