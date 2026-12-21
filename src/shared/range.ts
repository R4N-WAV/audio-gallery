/**
 * Single byte-range selection (RFC 9110 §14). Returns null to ignore the header
 * (serve full 200), 416 for an unsatisfiable range, otherwise an inclusive interval.
 */
export type RangeResult = null | 416 | { start: number; end: number }

export function selectRange(header: string | undefined, size: number): RangeResult {
  if (!header || header.length > 256) return null
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!m || (!m[1] && !m[2])) return null
  const n = BigInt(size)
  if (!n) return 416
  if (!m[1]) {
    const count = BigInt(m[2]!)
    if (!count) return 416
    return { start: Number(count >= n ? 0n : n - count), end: size - 1 }
  }
  const lo = BigInt(m[1])
  const hi = m[2] ? BigInt(m[2]) : n - 1n
  if (m[2] && hi < lo) return null
  if (lo >= n) return 416
  return { start: Number(lo), end: Number(hi >= n ? n - 1n : hi) }
}
