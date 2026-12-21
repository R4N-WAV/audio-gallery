import type { TrackSummary, Kind, Phase } from './dto.js'
import { dayRange } from './time.js'
import { searchKey, matchesTokens, tokenize } from './text.js'

export type SortKey =
  | 'newest' | 'oldest' | 'title-asc' | 'title-desc' | 'duration-asc' | 'duration-desc'
  | 'size-asc' | 'size-desc' | 'added-desc' | 'added-asc'

export const SORTS: { key: SortKey; label: string }[] = [
  { key: 'newest', label: 'Newest' }, { key: 'oldest', label: 'Oldest' },
  { key: 'title-asc', label: 'Title A–Z' }, { key: 'title-desc', label: 'Title Z–A' },
  { key: 'duration-desc', label: 'Longest' }, { key: 'duration-asc', label: 'Shortest' },
  { key: 'size-desc', label: 'Largest file' }, { key: 'size-asc', label: 'Smallest file' },
  { key: 'added-desc', label: 'Recently added' }, { key: 'added-asc', label: 'First added' },
]
export function isSortKey(s: unknown): s is SortKey { return SORTS.some((x) => x.key === s) }

const collator = new Intl.Collator('nb-NO', { numeric: true, sensitivity: 'base' })
const idCmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Deterministic: every order ends with a raw id comparison. Null durations always last. */
export function compareTracks(sort: SortKey): (a: TrackSummary, b: TrackSummary) => number {
  const desc = (x: number, y: number) => y - x
  const asc = (x: number, y: number) => x - y
  switch (sort) {
    case 'newest': return (a, b) => desc(a.galleryMs, b.galleryMs) || desc(a.addedMs, b.addedMs) || idCmp(b.id, a.id)
    case 'oldest': return (a, b) => asc(a.galleryMs, b.galleryMs) || asc(a.addedMs, b.addedMs) || idCmp(a.id, b.id)
    case 'title-asc': return (a, b) => collator.compare(a.title, b.title) || idCmp(a.id, b.id)
    case 'title-desc': return (a, b) => collator.compare(b.title, a.title) || idCmp(b.id, a.id)
    case 'added-desc': return (a, b) => desc(a.addedMs, b.addedMs) || idCmp(b.id, a.id)
    case 'added-asc': return (a, b) => asc(a.addedMs, b.addedMs) || idCmp(a.id, b.id)
    case 'size-asc': return (a, b) => asc(a.size, b.size) || idCmp(a.id, b.id)
    case 'size-desc': return (a, b) => desc(a.size, b.size) || idCmp(b.id, a.id)
    case 'duration-asc':
    case 'duration-desc': {
      const dir = sort === 'duration-asc' ? 1 : -1
      return (a, b) => {
        if (a.durationMs == null || b.durationMs == null) {
          if (a.durationMs == null && b.durationMs != null) return 1
          if (b.durationMs == null && a.durationMs != null) return -1
          return idCmp(a.id, b.id)
        }
        return dir * (a.durationMs - b.durationMs) || dir * idCmp(a.id, b.id)
      }
    }
  }
}

export type PrepFilter = 'ready' | 'processing' | 'failed'
export interface Filters {
  kinds: Kind[]
  formats: string[]
  prep: PrepFilter[]
  comments: 'any' | 'with' | 'without'
  dateFrom: string | null
  dateTo: string | null
  minSeconds: number | null
  maxSeconds: number | null
}
export const EMPTY_FILTERS: Filters = {
  kinds: [], formats: [], prep: [], comments: 'any', dateFrom: null, dateTo: null, minSeconds: null, maxSeconds: null,
}

export function activeFilterCount(f: Filters): number {
  return (f.kinds.length ? 1 : 0) + (f.formats.length ? 1 : 0) + (f.prep.length ? 1 : 0) +
    (f.comments !== 'any' ? 1 : 0) + (f.dateFrom || f.dateTo ? 1 : 0) +
    (f.minSeconds != null || f.maxSeconds != null ? 1 : 0)
}

export function prepOf(phase: Phase): PrepFilter {
  if (phase === 'ready') return 'ready'
  if (phase === 'rejected' || phase === 'preview_failed') return 'failed'
  return 'processing'
}

const keyCache = new WeakMap<TrackSummary, string>()
/** Summaries are immutable per gallery response, so their normalized keys are cached by identity. */
export function trackSearchKey(t: TrackSummary): string {
  let k = keyCache.get(t)
  if (k === undefined) { k = searchKey(`${t.title}\n${t.sourceName}`); keyCache.set(t, k) }
  return k
}

/** OR within a category, AND between categories. */
export function applyQuery(tracks: TrackSummary[], query: string, f: Filters, sort: SortKey, zone: string): TrackSummary[] {
  const tokens = tokenize(query)
  let range: { fromMs: number; toMs: number } | null = null
  if (f.dateFrom || f.dateTo) {
    const first = f.dateFrom ?? '1970-01-01', last = f.dateTo ?? '9999-12-31'
    range = dayRange(first <= last ? first : last, first <= last ? last : first, zone)
  }
  const out = tracks.filter((t) => {
    if (tokens.length && !matchesTokens(tokens, trackSearchKey(t))) return false
    if (f.kinds.length && !f.kinds.includes(t.kind)) return false
    if (f.formats.length && !f.formats.includes(t.format)) return false
    if (f.prep.length && !f.prep.includes(prepOf(t.phase))) return false
    if (f.comments === 'with' && t.noteCount === 0) return false
    if (f.comments === 'without' && t.noteCount > 0) return false
    if (range && (t.galleryMs < range.fromMs || t.galleryMs >= range.toMs)) return false
    if (f.minSeconds != null && (t.durationMs == null || t.durationMs < f.minSeconds * 1000)) return false
    if (f.maxSeconds != null && (t.durationMs == null || t.durationMs > f.maxSeconds * 1000)) return false
    return true
  })
  return out.sort(compareTracks(sort))
}
