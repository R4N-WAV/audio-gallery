/** Chunk i covers [iC, min(B,(i+1)C)). B must be positive. */
export function chunkCount(size: number, chunk: number): number {
  if (!(size > 0) || !(chunk > 0)) throw new RangeError('size and chunk must be positive')
  return Math.ceil(size / chunk)
}
export function chunkBounds(index: number, size: number, chunk: number): { start: number; end: number } {
  const start = index * chunk
  return { start, end: Math.min(size, start + chunk) }
}
export function retryDelayMs(attempt: number, random = Math.random): number {
  const cap = Math.min(30_000, 500 * 2 ** attempt)
  return Math.round(cap / 2 + random() * (cap / 2))
}
