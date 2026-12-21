import fsp from 'node:fs/promises'

/** Walk top-level MP4 boxes; return their types in order. */
export async function topLevelBoxes(file: string): Promise<string[]> {
  const fh = await fsp.open(file, 'r')
  try {
    const size = (await fh.stat()).size
    const out: string[] = []
    let pos = 0
    const h = Buffer.alloc(16)
    for (let i = 0; i < 1024 && pos + 8 <= size; i++) {
      await fh.read(h, 0, 16, pos)
      let len = h.readUInt32BE(0)
      const type = h.toString('latin1', 4, 8)
      if (len === 1) {
        const big = h.readBigUInt64BE(8)
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('box too large')
        len = Number(big)
      } else if (len === 0) len = size - pos
      if (len < 8 || pos + len > size) throw new Error(`invalid MP4 box ${JSON.stringify(type)}`)
      out.push(type)
      pos += len
    }
    return out
  } finally { await fh.close() }
}

export async function moovBeforeMdat(file: string): Promise<boolean> {
  const boxes = await topLevelBoxes(file)
  const moov = boxes.indexOf('moov'), mdat = boxes.indexOf('mdat')
  return moov >= 0 && mdat >= 0 && moov < mdat
}
