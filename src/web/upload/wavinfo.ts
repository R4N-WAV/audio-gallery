/** Small client-side peek at a WAV header (advisory only; the server validates fully). */
export interface PeekInfo { durationMs: number | null; sampleRate: number | null; channels: number | null }

export async function peekWav(file: File): Promise<PeekInfo> {
  const none = { durationMs: null, sampleRate: null, channels: null }
  try {
    const head = new DataView(await file.slice(0, 12).arrayBuffer())
    if (head.byteLength < 12 || head.getUint32(0, false) !== 0x52494646) return none
    let pos = 12, rate = 0, channels = 0, align = 0
    for (let i = 0; i < 64 && pos + 8 <= file.size; i++) {
      const h = new DataView(await file.slice(pos, pos + 24).arrayBuffer())
      const id = String.fromCharCode(h.getUint8(0), h.getUint8(1), h.getUint8(2), h.getUint8(3))
      const len = h.getUint32(4, true)
      if (id === 'fmt ' && h.byteLength >= 24) { channels = h.getUint16(10, true); rate = h.getUint32(12, true); align = h.getUint16(20, true) }
      if (id === 'data' && rate && align) return { durationMs: Math.round((1000 * Math.min(len, file.size - pos - 8) / align) / rate), sampleRate: rate, channels }
      pos += 8 + len + (len & 1)
    }
  } catch { /* advisory */ }
  return none
}
