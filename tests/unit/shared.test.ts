import { describe, expect, it } from 'vitest'
import { selectRange } from '../../src/shared/range.js'
import { civilToMs, dayRange, formatGalleryDate, msToCivil } from '../../src/shared/time.js'
import { titleFromFilename, searchKey, tokenize, matchesTokens, validateNoteBody, safeBasename } from '../../src/shared/text.js'
import { applyQuery, compareTracks, EMPTY_FILTERS } from '../../src/shared/sort.js'
import { chunkBounds, chunkCount, retryDelayMs } from '../../src/shared/chunks.js'
import type { TrackSummary } from '../../src/shared/dto.js'

describe('selectRange (pack §7 examples, 1000 bytes)', () => {
  it.each([
    ['bytes=0-1', { start: 0, end: 1 }], ['bytes=999-', { start: 999, end: 999 }], ['bytes=-20', { start: 980, end: 999 }],
    ['bytes=990-1200', { start: 990, end: 999 }], ['bytes=-2000', { start: 0, end: 999 }], ['bytes=1000-', 416],
    ['bytes=-0', 416], ['bytes=3-1', null], ['bytes=0-1,5-6', null], ['items=0-1', null], [undefined, null],
  ])('%s', (h, want) => expect(selectRange(h as string | undefined, 1000)).toEqual(want))
})

describe('Oslo civil time', () => {
  const Z = 'Europe/Oslo'
  it('refuses the spring-forward gap', () => expect(civilToMs({ date: '2026-03-29', time: '02:30' }, Z).kind).toBe('gap'))
  it('asks which offset in the autumn overlap', () => {
    const r = civilToMs({ date: '2026-10-25', time: '02:30' }, Z)
    expect(r.kind).toBe('ambiguous')
    if (r.kind === 'ambiguous') { expect(r.laterMs - r.earlierMs).toBe(3600_000); expect([r.earlierOffset, r.laterOffset]).toEqual(['+02:00', '+01:00']) }
  })
  it('round-trips ordinary times and formats with a 24 h clock', () => {
    const r = civilToMs({ date: '2026-12-20', time: '22:14' }, Z)
    expect(r.kind).toBe('ok')
    if (r.kind === 'ok') {
      expect(formatGalleryDate(r.ms, Z)).toBe('20 Dec 2026 · 22:14')
      expect(msToCivil(r.ms, Z)).toMatchObject({ date: '2026-12-20', time: '22:14' })
      expect(new Date(r.ms).toISOString()).toBe('2026-12-20T21:14:00.000Z')
    }
  })
  it('uses civil days, not 86 400 000 ms', () => {
    const { fromMs, toMs } = dayRange('2026-03-29', '2026-03-29', Z)
    expect(toMs - fromMs).toBe(23 * 3600_000)
    const autumn = dayRange('2026-10-25', '2026-10-25', Z)
    expect(autumn.toMs - autumn.fromMs).toBe(25 * 3600_000)
  })
  it('rejects malformed input', () => expect(civilToMs({ date: '2026-02-30', time: '10:00' }, Z).kind).toBe('invalid'))
})

describe('titles and search', () => {
  it('strips only the final supported extension and exterior space', () => {
    expect(titleFromFilename('  Beat 04 (v2).final.WAV ')).toBe('Beat 04 (v2).final')
    expect(titleFromFilename('mix.wav.wav')).toBe('mix.wav')
    expect(titleFromFilename('நிலா பாடல் — Mix 2.wav')).toBe('நிலா பாடல் — Mix 2')
    expect(titleFromFilename('Ærlig sang.wave')).toBe('Ærlig sang')
    expect(titleFromFilename('.wav')).toBe('.wav')
  })
  it('keeps Tamil combining marks and Norwegian letters in search keys', () => {
    const key = searchKey('நிலா பாடல் Ærlig Ø')
    expect(matchesTokens(tokenize('பாடல் ærlig'), key)).toBe(true)
    expect(matchesTokens(tokenize('ø nil'), key)).toBe(false)
    expect(searchKey('e\u0301')).toBe('é')
  })
  it('validates notes in code points and strips controls', () => {
    expect(validateNoteBody('Keep this second harmony\r\nok\u0007')).toBe('Keep this second harmony\nok')
    expect(validateNoteBody('   ')).toBeNull()
    expect(validateNoteBody('😀'.repeat(8000))).not.toBeNull()
    expect(validateNoteBody('😀'.repeat(8001))).toBeNull()
  })
  it('makes safe download names', () => {
    expect(safeBasename('../../etc/pass"wd.wav')).toBe('pass wd.wav')
    expect(safeBasename('..')).toBe('audio.wav')
  })
})

const T = (o: Partial<TrackSummary>): TrackSummary => ({
  id: '0', title: 't', kind: 'unclassified', galleryMs: 0, addedMs: 0, editSeq: 1, currentRev: 'r', phase: 'ready', durationMs: 1000,
  size: 1, sourceName: 't.wav', format: 'wav', sampleRate: 48000, channels: 2, noteCount: 0, warnings: [], errorMessage: null, candidate: null, ...o,
})

describe('ordering and filters', () => {
  it('sorts titles numerically with nb-NO and ties by id', () => {
    const list = [T({ id: 'b', title: 'Mix 10' }), T({ id: 'a', title: 'Mix 2' }), T({ id: 'c', title: 'Mix 2' })]
    expect(list.sort(compareTracks('title-asc')).map((t) => t.id)).toEqual(['a', 'c', 'b'])
  })
  it('newest uses gallery date, then added, then id; equal timestamps stay deterministic', () => {
    const list = [T({ id: 'a', galleryMs: 5, addedMs: 1 }), T({ id: 'b', galleryMs: 5, addedMs: 1 }), T({ id: 'c', galleryMs: 9 })]
    expect(list.sort(compareTracks('newest')).map((t) => t.id)).toEqual(['c', 'b', 'a'])
  })
  it('puts unknown durations last in both directions', () => {
    const list = [T({ id: 'n', durationMs: null }), T({ id: 'x', durationMs: 5 }), T({ id: 'y', durationMs: 9 })]
    expect([...list].sort(compareTracks('duration-asc')).map((t) => t.id)).toEqual(['x', 'y', 'n'])
    expect([...list].sort(compareTracks('duration-desc')).map((t) => t.id)).toEqual(['y', 'x', 'n'])
  })
  it('ORs within a category and ANDs between categories', () => {
    const list = [T({ id: '1', kind: 'beat', noteCount: 1 }), T({ id: '2', kind: 'demo' }), T({ id: '3', kind: 'other', noteCount: 2 })]
    const r = applyQuery(list, '', { ...EMPTY_FILTERS, kinds: ['beat', 'demo'], comments: 'with' }, 'newest', 'Europe/Oslo')
    expect(r.map((t) => t.id)).toEqual(['1'])
  })
  it('date range covers whole local days with the upper edge excluded', () => {
    const { fromMs, toMs } = dayRange('2026-12-20', '2026-12-20', 'Europe/Oslo')
    const list = [T({ id: 'in', galleryMs: toMs - 1 }), T({ id: 'out', galleryMs: toMs }), T({ id: 'first', galleryMs: fromMs })]
    const r = applyQuery(list, '', { ...EMPTY_FILTERS, dateFrom: '2026-12-20', dateTo: '2026-12-20' }, 'oldest', 'Europe/Oslo')
    expect(r.map((t) => t.id)).toEqual(['first', 'in'])
  })
})

describe('chunk math', () => {
  it('splits into ceil(B/C) pieces', () => {
    expect(chunkCount(8, 8)).toBe(1); expect(chunkCount(9, 8)).toBe(2); expect(chunkCount(7, 8)).toBe(1)
    expect(chunkBounds(1, 9, 8)).toEqual({ start: 8, end: 9 })
    expect(() => chunkCount(0, 8)).toThrow()
  })
  it('backs off to at most 30 s', () => {
    expect(retryDelayMs(0, () => 1)).toBe(500); expect(retryDelayMs(20, () => 1)).toBe(30000); expect(retryDelayMs(20, () => 0)).toBe(15000)
  })
})
