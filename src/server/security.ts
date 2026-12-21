import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Config } from './config.js'
import { AppError } from '../shared/errors.js'

export const IDENTITY_HEADER = 'tailscale-user-login'
const LOGIN_RE = /^[A-Za-z0-9._%+@:-]{1,256}$/

function headerValues(req: FastifyRequest, name: string): string[] {
  const raw = req.raw.rawHeaders
  const out: string[] = []
  for (let i = 0; i < raw.length; i += 2) if (raw[i]!.toLowerCase() === name) out.push(raw[i + 1]!)
  return out
}

/**
 * Identity: production trusts only the single Tailscale-User-Login header injected by
 * Tailscale Serve on this loopback-bound host. Absent, repeated, malformed or different
 * identities are rejected before any content is handled. Development/test uses a fixture user.
 */
export function resolveIdentity(req: FastifyRequest, cfg: Config): string {
  if (cfg.mode !== 'production') {
    // Development: a fixture user, but a supplied identity header must still match it.
    const vals = headerValues(req, IDENTITY_HEADER)
    if (vals.length > 1) throw new AppError(401, 'unauthenticated', 'Repeated identity header.')
    if (vals.length === 1 && vals[0] !== cfg.ownerLogin) throw new AppError(403, 'forbidden', 'This gallery belongs to someone else.')
    return cfg.ownerLogin
  }
  const vals = headerValues(req, IDENTITY_HEADER)
  if (vals.length === 0) throw new AppError(401, 'unauthenticated', 'Sign in to your private network to open this gallery.')
  if (vals.length > 1) throw new AppError(401, 'unauthenticated', 'Repeated identity header.')
  const login = vals[0]!.trim()
  if (!LOGIN_RE.test(login)) throw new AppError(401, 'unauthenticated', 'Malformed identity.')
  if (login !== cfg.ownerLogin) throw new AppError(403, 'forbidden', 'This gallery belongs to someone else.')
  return login
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function checkRequestOrigin(req: FastifyRequest, cfg: Config): void {
  const host = req.headers.host ?? ''
  const allowedHosts = new Set([new URL(cfg.appOrigin).host, ...cfg.extraHosts])
  if (!allowedHosts.has(host)) throw new AppError(421, 'bad_origin', 'Unexpected host.')
  const site = req.headers['sec-fetch-site']
  if (site === 'cross-site') throw new AppError(403, 'bad_origin', 'Cross-site requests are refused.')
  if (WRITE_METHODS.has(req.method)) {
    if (req.headers.origin !== cfg.appOrigin) throw new AppError(403, 'bad_origin', 'Writes must come from the gallery page itself.')
    if (req.headers['x-gallery-request'] !== '1') throw new AppError(403, 'bad_origin', 'Missing request marker.')
    if (site && site !== 'same-origin') throw new AppError(403, 'bad_origin', 'Cross-site requests are refused.')
  }
}

export const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
  "media-src 'self'", "connect-src 'self'", "worker-src 'self'", "font-src 'self'",
  "manifest-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
].join('; ')

export function registerSecurity(app: FastifyInstance, cfg: Config): void {
  app.decorateRequest('owner', '')
  app.addHook('onRequest', async (req) => {
    checkRequestOrigin(req, cfg)
    req.owner = resolveIdentity(req, cfg)
  })
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('Content-Security-Policy', CSP)
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Referrer-Policy', 'no-referrer')
    reply.header('X-Frame-Options', 'DENY')
    reply.header('Cross-Origin-Resource-Policy', 'same-origin')
    reply.header('Cross-Origin-Opener-Policy', 'same-origin')
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    if (!reply.hasHeader('cache-control')) reply.header('Cache-Control', 'private, no-store')
    return payload
  })
}

declare module 'fastify' {
  interface FastifyRequest { owner: string }
}
