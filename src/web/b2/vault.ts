/**
 * Password sign-in. The storage key is encrypted in the browser (PBKDF2-SHA256, 600 000 iterations →
 * AES-256-GCM) and the ciphertext is published as vault.json next to the site. Any device then signs
 * in with the password alone. Only the password protects the recordings, so a long one is required.
 */
import type { StorageConfig } from './config'

export interface Vault { v: 1; kdf: 'PBKDF2-SHA256'; iterations: number; salt: string; iv: string; data: string }

export const MIN_PASSWORD = 12
const ITERATIONS = 600_000
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

export function passwordProblem(p: string): string | null {
  if ([...p].length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters. A short sentence you will remember works well.`
  if (/^(.)\1+$/.test(p) || /^(?:0123456789|1234567890|password)/i.test(p)) return 'That password is too easy to guess.'
  return null
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

export async function sealVault(cfg: StorageConfig, password: string, iterations = ITERATIONS): Promise<Vault> {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, salt, iterations)
  const plain = new TextEncoder().encode(JSON.stringify({ endpoint: cfg.endpoint, bucket: cfg.bucket, keyId: cfg.keyId, appKey: cfg.appKey, ...(cfg.scheme ? { scheme: cfg.scheme } : {}) }))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, plain))
  return { v: 1, kdf: 'PBKDF2-SHA256', iterations, salt: b64(salt), iv: b64(iv), data: b64(ct) }
}

/** Returns null for a wrong password (AES-GCM authentication fails). */
export async function openVault(v: Vault, password: string): Promise<StorageConfig | null> {
  try {
    const key = await deriveKey(password, unb64(v.salt), v.iterations)
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) as BufferSource }, key, unb64(v.data) as BufferSource)
    return JSON.parse(new TextDecoder().decode(plain)) as StorageConfig
  } catch { return null }
}

export function isVault(x: unknown): x is Vault {
  const o = x as Vault
  return !!o && o.v === 1 && o.kdf === 'PBKDF2-SHA256' && typeof o.salt === 'string' && typeof o.iv === 'string' && typeof o.data === 'string' && o.iterations >= 100_000
}

/** vault.json sits next to the site's index.html. */
export function vaultUrl(): string { return new URL('vault.json', document.baseURI).href }

export async function fetchVault(): Promise<Vault | null> {
  try {
    const res = await fetch(`${vaultUrl()}?t=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) return null
    const v = await res.json() as unknown
    return isVault(v) ? v : null
  } catch { return null }
}

/** True only when the site certainly has no sign-in yet; a network failure is not an answer. */
export async function vaultMissing(): Promise<boolean> {
  try { return (await fetch(`${vaultUrl()}?t=${Date.now()}`, { cache: 'no-store' })).status === 404 } catch { return false }
}

/**
 * GitHub's "new file" page prefilled with vault.json on the Pages branch: the owner only presses
 * "Commit changes". Derived from the site address (owner.github.io/repo/).
 */
export function githubPublishUrl(v: Vault): string | null {
  const owner = /^([a-z0-9-]+)\.github\.io$/i.exec(location.hostname)?.[1]
  const repo = location.pathname.split('/').filter(Boolean)[0]
  if (!owner || !repo) return null
  const value = JSON.stringify(v, null, 1)
  return `https://github.com/${owner}/${repo}/new/gh-pages?filename=vault.json&value=${encodeURIComponent(value)}&message=${encodeURIComponent('Gallery sign-in (encrypted)')}`
}
