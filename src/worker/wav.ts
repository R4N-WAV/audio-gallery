import fsp from 'node:fs/promises'
import { parseWavFrom, type WavInfo, type WavLimits } from '../shared/wavparse.js'
export { MediaError, type WavInfo, type WavLimits, type PcmCodec } from '../shared/wavparse.js'

/** Server-side: parse a WAV file on disk with the shared, tested RIFF walker. */
export async function parseWav(file: string, limits: WavLimits): Promise<WavInfo> {
  const fh = await fsp.open(file, 'r')
  try {
    const size = (await fh.stat()).size
    return await parseWavFrom({
      size,
      async read(pos, len) { const buf = Buffer.alloc(len); const { bytesRead } = await fh.read(buf, 0, len, pos); return buf.subarray(0, bytesRead) },
    }, limits)
  } finally { await fh.close() }
}
