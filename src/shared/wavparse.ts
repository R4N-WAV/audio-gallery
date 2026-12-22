export type PcmCodec = 'pcm_s16le' | 'pcm_s24le' | 'pcm_s32le' | 'pcm_f32le'

export interface WavInfo {
  format: 'wav'
  codec: PcmCodec
  sampleRate: number
  channels: number
  bitsPerSample: number
  blockAlign: number
  extensible: boolean
  dataOffset: number
  dataBytes: number
  frames: number
  durationMs: number
  chunks: string[]
  /** The header carried a streaming placeholder size; the audio runs to the end of the file. */
  streamingHeader: boolean
  /** Recording date/time written inside the file (Broadcast WAV "bext" origination), as local wall time. */
  origination: { date: string; time: string } | null
}

const MB = (n: number) => `${(n / 1e6).toFixed(1)} MB`
/** Sizes written by streaming tools that did not know the length in advance. */
const PLACEHOLDER_SIZES = new Set([0xffffffff, 0x7fffffff, 0xfffffffe, 0])

export class MediaError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

const KSDATAFORMAT_TAIL = [0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71]
const MAX_CHUNKS = 4096

export interface WavLimits { maxDurationSeconds: number }

/** Random-access byte source: a file handle on the server, a Blob in the browser. */
export interface ByteReader { size: number; read(pos: number, len: number): Promise<Uint8Array> }

class View {
  constructor(readonly b: Uint8Array) {}
  get length() { return this.b.length }
  u16(o: number) { return this.b[o]! | (this.b[o + 1]! << 8) }
  u32(o: number) { return (this.b[o]! | (this.b[o + 1]! << 8) | (this.b[o + 2]! << 16)) + this.b[o + 3]! * 0x1000000 }
  str(a: number, z: number) { let s = ''; for (let i = a; i < z; i++) s += String.fromCharCode(this.b[i]!); return s }
  sub(a: number, z?: number) { return new View(this.b.subarray(a, z)) }
  eq(other: number[]) { return other.length === this.b.length && other.every((x, i) => x === this.b[i]) }
}

/**
 * Walk RIFF/WAVE chunks with little-endian lengths, even-byte padding and checked bounds.
 * Never assumes a 44-byte header. Skips LIST, bext, cue, JUNK and other legal metadata.
 */
export async function parseWavFrom(r: ByteReader, limits: WavLimits): Promise<WavInfo> {
  const readAt = async (_: unknown, pos: number, len: number) => new View(await r.read(pos, len))
  const fh = null
  {
    const size = r.size
    if (size === 0) throw new MediaError('empty', 'The file is empty (0 bytes).')
    const head = await readAt(fh, 0, 12)
    if (head.length < 12) throw new MediaError('truncated', 'The file is too short to be a WAV file.')
    const magic = head.str(0, 4)
    if (magic === 'RF64' || magic === 'BW64') throw new MediaError('rf64_unsupported', 'RF64/BW64 (WAV over 4 GB) is not supported in this version.')
    if (magic === 'RIFX') throw new MediaError('unsupported_format', 'Big-endian WAV (RIFX) is not supported.')
    if (magic !== 'RIFF' || head.str(8, 12) !== 'WAVE') {
      throw new MediaError('not_wav', 'This is not a WAV file. Export a WAV from your DAW and try again.')
    }
    let pos = 12
    let fmt: View | null = null
    let dataOffset = -1, dataBytes = -1
    let streamingHeader = false
    let origination: { date: string; time: string } | null = null
    const chunks: string[] = []
    for (let n = 0; n < MAX_CHUNKS && pos + 8 <= size; n++) {
      const h = await readAt(fh, pos, 8)
      if (h.length < 8) break
      const id = h.str(0, 4)
      const len = h.u32(4)
      if (!/^[\x20-\x7e]{4}$/.test(id)) {
        if (dataOffset >= 0) break // trailing garbage after audio: ignore
        throw new MediaError('corrupt', 'The WAV structure is damaged (invalid chunk id).')
      }
      const bodyStart = pos + 8
      const bodyEnd = bodyStart + len
      if (!Number.isSafeInteger(bodyEnd)) throw new MediaError('corrupt', 'The WAV structure is damaged.')
      chunks.push(id)
      if (id === 'bext' && len >= 338 && bodyEnd <= size) {
        // EBU Tech 3285: OriginationDate (10 chars, yyyy-mm-dd) at 320, OriginationTime (8 chars, hh:mm:ss) at 330.
        const b = await readAt(fh, bodyStart + 320, 18)
        const date = b.str(0, 10).replace(/[:/ _.]/g, '-'), time = b.str(10, 18).replace(/[-/ _.]/g, ':')
        if (/^(19|20)\d\d-\d\d-\d\d$/.test(date) && /^\d\d:\d\d:\d\d$/.test(time)) origination = { date, time }
      }
      if (id === 'fmt ') {
        if (fmt) throw new MediaError('corrupt', 'The WAV file has two format chunks.')
        if (len < 16 || len > 1024) throw new MediaError('corrupt', 'The WAV format chunk has an invalid size.')
        if (bodyEnd > size) throw new MediaError('truncated', 'The file ends inside the format chunk.')
        fmt = await readAt(fh, bodyStart, len)
      } else if (id === 'data') {
        if (dataOffset >= 0) throw new MediaError('corrupt', 'The WAV file has two data chunks.')
        if (!fmt) throw new MediaError('corrupt', 'Audio data appears before the format description.')
        dataOffset = bodyStart
        dataBytes = len
        if (PLACEHOLDER_SIZES.has(len) && size > bodyStart) {
          // Streaming writers (converters, downloaders) leave a placeholder size: the audio runs to end of file.
          streamingHeader = true
          dataBytes = size - bodyStart
          break
        }
        if (bodyEnd > size) {
          throw new MediaError('truncated', `The file is cut short: its header says ${MB(len)} of audio, but only ${MB(size - bodyStart)} is there. The download or export was probably interrupted. Export or download it again.`)
        }
      } else if (bodyEnd > size) {
        if (dataOffset >= 0) break // damaged trailing metadata after audio: audio itself is intact
        throw new MediaError('truncated', 'The file is truncated inside a metadata chunk.')
      }
      pos = bodyEnd + (len & 1)
    }
    if (!fmt) throw new MediaError('corrupt', 'The WAV file has no format chunk.')
    if (dataOffset < 0) throw new MediaError('corrupt', 'The WAV file has no audio data chunk.')

    let tag = fmt.u16(0)
    const channels = fmt.u16(2)
    const sampleRate = fmt.u32(4)
    const blockAlign = fmt.u16(12)
    const bits = fmt.u16(14)
    let extensible = false
    if (tag === 0xfffe) {
      extensible = true
      if (fmt.length < 40 || fmt.u16(16) < 22) throw new MediaError('corrupt', 'The extensible WAV header is incomplete.')
      const validBits = fmt.u16(18)
      const sub = fmt.sub(24, 40)
      if (!sub.sub(2).eq(KSDATAFORMAT_TAIL)) throw new MediaError('unsupported_format', 'Unsupported WAV sub-format.')
      tag = sub.u16(0)
      if (validBits !== 0 && validBits > bits) throw new MediaError('corrupt', 'The WAV header declares more valid bits than its container.')
    }
    let codec: PcmCodec
    if (tag === 1) {
      if (bits === 16) codec = 'pcm_s16le'
      else if (bits === 24) codec = 'pcm_s24le'
      else if (bits === 32) codec = 'pcm_s32le'
      else throw new MediaError('unsupported_format', `${bits}-bit integer WAV is not supported. Export 16, 24 or 32-bit.`)
    } else if (tag === 3) {
      if (bits !== 32) throw new MediaError('unsupported_format', `${bits}-bit float WAV is not supported. Export 32-bit float or integer PCM.`)
      codec = 'pcm_f32le'
    } else {
      throw new MediaError('unsupported_format', 'This WAV uses a compressed or unusual encoding. Export uncompressed PCM or 32-bit float.')
    }
    if (channels === 0) throw new MediaError('corrupt', 'The WAV header declares zero channels.')
    if (channels > 2) throw new MediaError('multichannel', `This file has ${channels} channels. Only mono and stereo are supported; export a stereo bounce.`)
    if (sampleRate < 8000 || sampleRate > 192000) throw new MediaError('bad_rate', `Sample rate ${sampleRate} Hz is outside the supported 8–192 kHz.`)
    if (blockAlign !== channels * (bits / 8)) throw new MediaError('corrupt', 'The WAV block alignment does not match its channels and bit depth.')
    if (dataBytes === 0) throw new MediaError('empty', 'The WAV file contains no audio.')
    // A streamed file may stop mid-frame; the playable audio is the whole frames.
    if (streamingHeader) dataBytes -= dataBytes % blockAlign
    if (dataBytes === 0) throw new MediaError('empty', 'The WAV file contains no audio.')
    if (dataBytes % blockAlign !== 0) throw new MediaError('partial_frame', 'The audio data ends with an incomplete sample frame. Re-export the file.')
    const frames = dataBytes / blockAlign
    const durationMs = Math.round((1000 * frames) / sampleRate)
    if (frames / sampleRate > limits.maxDurationSeconds) {
      throw new MediaError('too_long', `The recording is longer than the ${Math.round(limits.maxDurationSeconds / 60)}-minute limit.`)
    }
    void fh
    return { format: 'wav', codec, sampleRate, channels, bitsPerSample: bits, blockAlign, extensible, dataOffset, dataBytes, frames, durationMs, chunks, streamingHeader, origination }
  }
}
