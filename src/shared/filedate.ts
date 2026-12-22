import { civilToMs } from './time.js'

const MIN_MS = Date.UTC(1990, 0, 1)

/**
 * The gallery date for a new recording comes from the file itself: the recording date written inside
 * the WAV when present, otherwise the file's modified time (when it was exported), and only as a last
 * resort the moment of upload. Implausible values (before 1990, or in the future) are ignored.
 */
export function fileGalleryMs(opts: { origination: { date: string; time: string } | null; lastModified: number | null; now: number; zone: string }): { ms: number; source: 'embedded' | 'modified' | 'upload' } {
  const ok = (ms: number) => Number.isFinite(ms) && ms >= MIN_MS && ms <= opts.now + 5 * 60_000
  if (opts.origination) {
    const r = civilToMs({ date: opts.origination.date, time: opts.origination.time.slice(0, 5) }, opts.zone)
    const secs = Number(opts.origination.time.slice(6, 8)) * 1000
    const ms = r.kind === 'ok' ? r.ms + secs : r.kind === 'ambiguous' ? r.earlierMs + secs : NaN
    if (ok(ms)) return { ms, source: 'embedded' }
  }
  if (opts.lastModified != null && ok(opts.lastModified)) return { ms: opts.lastModified, source: 'modified' }
  return { ms: opts.now, source: 'upload' }
}
