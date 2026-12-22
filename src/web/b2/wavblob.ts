import { MediaError, parseWavFrom, type WavInfo } from '../../shared/wavparse'

export { MediaError }
export interface BrowserValidation { info: WavInfo; peak: number | null; warnings: string[] }

export function blobReader(b: Blob) {
  return { size: b.size, read: async (pos: number, len: number) => new Uint8Array(await b.slice(pos, Math.min(b.size, pos + len)).arrayBuffer()) }
}

/**
 * Validate in the browser before any byte is uploaded: the shared RIFF walker, then for float WAVs a
 * full scan for NaN/Infinity and over-unity peaks (integer PCM cannot hold invalid samples).
 */
export async function validateWavBlob(file: Blob, maxDurationSeconds = 3600, onProgress?: (f: number) => void): Promise<BrowserValidation> {
  const info = await parseWavFrom(blobReader(file), { maxDurationSeconds })
  const warnings: string[] = []
  if (info.streamingHeader) warnings.push('This WAV was written by a streaming tool (no length in its header). The original is kept exactly as is; its length was taken from the file itself.')
  let peak: number | null = null
  if (info.codec === 'pcm_f32le') {
    peak = 0
    const step = 4 * 1024 * 1024
    for (let pos = 0; pos < info.dataBytes; pos += step) {
      const len = Math.min(step, info.dataBytes - pos)
      const buf = await file.slice(info.dataOffset + pos, info.dataOffset + pos + len).arrayBuffer()
      const f = new Float32Array(buf, 0, Math.floor(buf.byteLength / 4))
      for (let i = 0; i < f.length; i++) {
        const v = f[i]!
        if (v !== v || v === Infinity || v === -Infinity) throw new MediaError('non_finite', 'The file contains invalid (NaN or infinite) float samples.')
        const a = v < 0 ? -v : v
        if (a > peak) peak = a
      }
      onProgress?.(Math.min(1, (pos + len) / info.dataBytes))
    }
    if (peak > 1) warnings.push(`Peaks reach ${(20 * Math.log10(peak)).toFixed(1)} dBFS (over full scale). The original is kept untouched; the listening copy may distort at those peaks.`)
  }
  return { info, peak, warnings }
}
