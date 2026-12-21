import path from 'node:path'

export type Mode = 'production' | 'development' | 'test'

export interface Config {
  mode: Mode
  appName: string
  appOrigin: string
  /** Exact Tailscale-User-Login accepted in production; fixture login in development/test. */
  ownerLogin: string
  root: string
  libraryZone: string
  bindHost: string
  port: number
  maxSourceBytes: number
  chunkBytes: number
  minFreeBytes: number
  maxDurationSeconds: number
  encoderConcurrency: number
  encodeDeadlineSeconds: number
  decoderSandbox: 'unshare' | 'none'
  transferIdleMs: number
  webRoot: string | null
  /** Additional Host header values accepted (e.g. the loopback bind address behind Serve). */
  extraHosts: string[]
}

export class ConfigError extends Error {}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])

function int(env: NodeJS.ProcessEnv, key: string, def: number, min: number, max: number): number {
  const raw = env[key]
  if (raw === undefined || raw === '') return def
  if (!/^\d+$/.test(raw)) throw new ConfigError(`${key} must be a non-negative integer`)
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new ConfigError(`${key} must be between ${min} and ${max}`)
  return n
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const modeRaw = env.GALLERY_MODE ?? 'production'
  if (!['production', 'development', 'test'].includes(modeRaw)) throw new ConfigError('GALLERY_MODE must be production, development or test')
  const mode = modeRaw as Mode
  if (mode !== 'production' && env.NODE_ENV === 'production') {
    throw new ConfigError('Development/test mode is refused when NODE_ENV=production')
  }
  const bindHost = env.BIND_HOST ?? '127.0.0.1'
  if (!LOOPBACK.has(bindHost)) throw new ConfigError('BIND_HOST must be a loopback address; expose the app only through Tailscale Serve')
  const port = int(env, 'PORT', 4317, 1, 65535)
  const root = env.GALLERY_ROOT ?? ''
  if (!root || !path.isAbsolute(root)) throw new ConfigError('GALLERY_ROOT must be an absolute path')

  let appOrigin = env.APP_ORIGIN ?? ''
  let ownerLogin = env.OWNER_LOGIN ?? ''
  if (mode === 'production') {
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(appOrigin)) throw new ConfigError('APP_ORIGIN must be an https origin such as https://host.tailnet.ts.net')
    if (!ownerLogin || ownerLogin === 'replace-with-exact-login' || /[\s,]/.test(ownerLogin)) {
      throw new ConfigError('OWNER_LOGIN must be the exact Tailscale login of the owner')
    }
    if (env.DEV_LOGIN) throw new ConfigError('DEV_LOGIN is not allowed in production')
  } else {
    appOrigin ||= `http://127.0.0.1:${port}`
    if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(appOrigin)) {
      throw new ConfigError('Development APP_ORIGIN must be a loopback http origin')
    }
    ownerLogin = env.DEV_LOGIN ?? 'dev-owner@localhost'
  }

  const chunkBytes = int(env, 'CHUNK_BYTES', 8 * 1024 * 1024, 64 * 1024, 64 * 1024 * 1024)
  const sandbox = env.DECODER_SANDBOX ?? 'unshare'
  if (sandbox !== 'unshare' && sandbox !== 'none') throw new ConfigError('DECODER_SANDBOX must be unshare or none')

  return {
    mode,
    appName: (env.APP_NAME ?? 'Audio Gallery').slice(0, 60),
    appOrigin,
    ownerLogin,
    root,
    libraryZone: env.LIBRARY_TZ ?? 'Europe/Oslo',
    bindHost,
    port,
    maxSourceBytes: int(env, 'MAX_SOURCE_BYTES', 1024 ** 3, 1024, 16 * 1024 ** 3),
    chunkBytes,
    minFreeBytes: int(env, 'MIN_FREE_BYTES', 5 * 1024 ** 3, 0, 2 ** 50),
    maxDurationSeconds: int(env, 'MAX_DURATION_SECONDS', 3600, 1, 6 * 3600),
    encoderConcurrency: int(env, 'ENCODER_CONCURRENCY', 1, 1, 4),
    encodeDeadlineSeconds: int(env, 'ENCODE_DEADLINE_SECONDS', 900, 10, 6 * 3600),
    decoderSandbox: sandbox,
    transferIdleMs: 24 * 3600 * 1000,
    webRoot: env.WEB_ROOT ?? null,
    extraHosts: [`${bindHost}:${port}`, `localhost:${port}`],
    ...overrides,
  }
}
