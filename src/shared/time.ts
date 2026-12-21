import { Temporal } from '@js-temporal/polyfill'

/** Civil date/time strings as used by <input type=date> and <input type=time>. */
export interface Civil { date: string; time: string }

export type CivilResult =
  | { kind: 'ok'; ms: number }
  | { kind: 'gap'; message: string }
  | { kind: 'ambiguous'; earlierMs: number; laterMs: number; earlierOffset: string; laterOffset: string }
  | { kind: 'invalid' }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/

function plain(c: Civil): Temporal.PlainDateTime | null {
  if (!DATE_RE.test(c.date) || !TIME_RE.test(c.time)) return null
  try { return Temporal.PlainDateTime.from(`${c.date}T${c.time}`, { overflow: 'reject' }) } catch { return null }
}

/** Convert library wall time to an instant. Nonexistent times are refused; ambiguous times ask. */
export function civilToMs(c: Civil, zone: string): CivilResult {
  const p = plain(c)
  if (!p) return { kind: 'invalid' }
  const earlier = p.toZonedDateTime(zone, { disambiguation: 'earlier' })
  const later = p.toZonedDateTime(zone, { disambiguation: 'later' })
  if (!earlier.toPlainDateTime().equals(p)) {
    return { kind: 'gap', message: `${c.time} does not exist on ${c.date} in ${zone} (clocks change). Choose another time.` }
  }
  if (earlier.epochMilliseconds !== later.epochMilliseconds) {
    return {
      kind: 'ambiguous', earlierMs: earlier.epochMilliseconds, laterMs: later.epochMilliseconds,
      earlierOffset: earlier.offset, laterOffset: later.offset,
    }
  }
  return { kind: 'ok', ms: earlier.epochMilliseconds }
}

export function msToCivil(ms: number, zone: string): Civil & { seconds: number } {
  const z = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone)
  const pad = (n: number) => String(n).padStart(2, '0')
  return { date: z.toPlainDate().toString(), time: `${pad(z.hour)}:${pad(z.minute)}`, seconds: z.second }
}

/** [start of first local day, start of the day after the last), never a fixed 86 400 000 ms. */
export function dayRange(firstDate: string, lastDate: string, zone: string): { fromMs: number; toMs: number } {
  const first = Temporal.PlainDate.from(firstDate).toZonedDateTime({ timeZone: zone })
  const afterLast = Temporal.PlainDate.from(lastDate).add({ days: 1 }).toZonedDateTime({ timeZone: zone })
  return { fromMs: first.epochMilliseconds, toMs: afterLast.epochMilliseconds }
}

const formatters = new Map<string, Intl.DateTimeFormat>()
function fmt(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, day: 'numeric', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
    formatters.set(zone, f)
  }
  return f
}

/** "20 Dec 2026 · 22:14" in the library zone. */
export function formatGalleryDate(ms: number, zone: string): string {
  const parts = fmt(zone).formatToParts(ms)
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? ''
  return `${get('day')} ${get('month')} ${get('year')} · ${get('hour')}:${get('minute')}`
}

export function formatDuration(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '–:––'
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

export function formatBytes(n: number): string {
  if (n < 1000) return `${n} B`
  if (n < 1e6) return `${(n / 1e3).toFixed(1)} kB`
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`
  return `${(n / 1e9).toFixed(2)} GB`
}
