/**
 * AWS Signature Version 4 for S3-compatible storage (Backblaze B2), synchronous so a user's tap
 * can assign a freshly presigned media URL and call play() without awaiting anything.
 */
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'

export interface S3Credentials { accessKeyId: string; secretAccessKey: string; region: string }

const enc = (s: string) => utf8ToBytes(s)
const hex = (b: Uint8Array) => bytesToHex(b)

/** RFC 3986 encoding as S3 expects: everything except unreserved characters. */
export function uriEncode(s: string, keepSlash = false): string {
  let out = ''
  for (const ch of new TextEncoder().encode(s)) {
    const c = String.fromCharCode(ch)
    if (/[A-Za-z0-9\-_.~]/.test(c) || (keepSlash && c === '/')) out += c
    else out += '%' + ch.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}

export function amzDate(d: Date): { amz: string; short: string } {
  const iso = d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  return { amz: iso, short: iso.slice(0, 8) }
}

function signingKey(secret: string, short: string, region: string): Uint8Array {
  const kDate = hmac(sha256, enc(`AWS4${secret}`), enc(short))
  const kRegion = hmac(sha256, kDate, enc(region))
  const kService = hmac(sha256, kRegion, enc('s3'))
  return hmac(sha256, kService, enc('aws4_request'))
}

function canonicalQuery(q: Record<string, string>): string {
  return Object.keys(q).sort().map((k) => `${uriEncode(k)}=${uriEncode(q[k]!)}`).join('&')
}

export interface SignInput {
  method: string
  host: string
  path: string // already the object path, e.g. /bucket/key (unencoded)
  query?: Record<string, string>
  headers?: Record<string, string>
  payloadHash?: string
  date?: Date
}

/** Returns headers to send (Authorization, x-amz-date, x-amz-content-sha256 and the given ones). */
export function signRequest(c: S3Credentials, i: SignInput): Record<string, string> {
  const { amz, short } = amzDate(i.date ?? new Date())
  const payload = i.payloadHash ?? 'UNSIGNED-PAYLOAD'
  const headers: Record<string, string> = { ...(i.headers ?? {}), host: i.host, 'x-amz-date': amz, 'x-amz-content-sha256': payload }
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort()
  const lower: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ')
  const canonical = [i.method, uriEncode(i.path, true), canonicalQuery(i.query ?? {}),
    names.map((n) => `${n}:${lower[n]}\n`).join(''), names.join(';'), payload].join('\n')
  const scope = `${short}/${c.region}/s3/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', amz, scope, hex(sha256(enc(canonical)))].join('\n')
  const sig = hex(hmac(sha256, signingKey(c.secretAccessKey, short, c.region), enc(toSign)))
  const out: Record<string, string> = { ...headers }
  delete out.host
  out.Authorization = `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}`
  return out
}

/** Presigned GET URL (query-string auth). Range requests work because Range is not signed. */
export function presign(c: S3Credentials, i: { method?: string; host: string; path: string; expires: number; query?: Record<string, string>; date?: Date; scheme?: string }): string {
  const { amz, short } = amzDate(i.date ?? new Date())
  const scope = `${short}/${c.region}/s3/aws4_request`
  const q: Record<string, string> = {
    ...(i.query ?? {}),
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${c.accessKeyId}/${scope}`, 'X-Amz-Date': amz,
    'X-Amz-Expires': String(i.expires), 'X-Amz-SignedHeaders': 'host',
  }
  const canonical = [i.method ?? 'GET', uriEncode(i.path, true), canonicalQuery(q), `host:${i.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', amz, scope, hex(sha256(enc(canonical)))].join('\n')
  const sig = hex(hmac(sha256, signingKey(c.secretAccessKey, short, c.region), enc(toSign)))
  return `${i.scheme ?? 'https'}://${i.host}${uriEncode(i.path, true)}?${canonicalQuery(q)}&X-Amz-Signature=${sig}`
}

export function sha256Hex(data: Uint8Array | string): string { return hex(sha256(typeof data === 'string' ? enc(data) : data)) }
