/** Text rules shared by browser and server. Lengths are Unicode code points. */
export const SUPPORTED_EXTENSIONS = ['.wav', '.wave'] as const
export const ACCEPT_ATTRIBUTE = '.wav,.wave,audio/wav,audio/x-wav,audio/wave'

export function codePointLength(s: string): number { return [...s].length }

// C0/C1 controls except tab/newline; plus bidi overrides that could disguise text.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g

export function stripControls(s: string, allowNewlines: boolean): string {
  const cleaned = s.replace(CONTROL, '')
  return allowNewlines ? cleaned.replace(/\r\n?/g, '\n') : cleaned.replace(/[\t\n\r]+/g, ' ')
}

/** Title from filename: strip only the final supported extension and exterior space. */
export function titleFromFilename(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? name).trim()
  const lower = base.toLowerCase()
  let title = base
  for (const ext of SUPPORTED_EXTENSIONS) {
    if (lower.endsWith(ext) && base.length > ext.length) { title = base.slice(0, -ext.length); break }
  }
  title = stripControls(title, false).trim()
  if (!title) title = 'Untitled'
  return clampCodePoints(title, 240)
}

export function clampCodePoints(s: string, max: number): string {
  const cps = [...s]
  return cps.length <= max ? s : cps.slice(0, max).join('')
}

/** NFC-normalized, lowercase search key. Combining marks (Tamil) and Norwegian letters are kept. */
export function searchKey(s: string): string {
  return s.normalize('NFC').toLocaleLowerCase('nb-NO').replace(/\s+/g, ' ').trim()
}

export function tokenize(query: string): string[] {
  return searchKey(query).split(' ').filter(Boolean)
}

/** Every token must occur somewhere in the combined haystack. */
export function matchesTokens(tokens: string[], haystackKey: string): boolean {
  return tokens.every((t) => haystackKey.includes(t))
}

export function validateTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = stripControls(raw, false).trim()
  const n = codePointLength(t)
  return n >= 1 && n <= 240 ? t : null
}

export function validateNoteBody(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = stripControls(raw, true)
  const n = codePointLength(t.trim())
  return n >= 1 && codePointLength(t) <= 8000 ? t : null
}

/** Safe download basename: strip controls, separators and path elements; keep extension. */
export function safeBasename(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(CONTROL, '').replace(/[\t\n\r"]/g, ' ').trim()
  const cleaned = base.replace(/^\.+/, '')
  return cleaned || 'audio.wav'
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function isUuid(s: unknown): s is string { return typeof s === 'string' && UUID_RE.test(s) }
export function isSha256Hex(s: unknown): s is string { return typeof s === 'string' && /^[0-9a-f]{64}$/.test(s) }
