import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import fastifyStatic from '@fastify/static'
import type { Config } from './config.js'
import type { DB } from './db.js'
import { Layout } from './storage.js'
import { registerSecurity } from './security.js'
import { TransferService, registerTransferRoutes } from './transfers.js'
import { registerLibraryRoutes } from './library.js'
import { registerMediaRoutes } from './media.js'
import { AppError } from '../shared/errors.js'
import type { ApiErrorBody } from '../shared/dto.js'

export interface BuiltApp { app: FastifyInstance; transfers: TransferService }

export async function buildApp(cfg: Config, db: DB, opts: { logger?: boolean } = {}): Promise<BuiltApp> {
  const layout = new Layout(cfg.root)
  layout.ensure()
  const app = Fastify({
    // Never log notes, search terms, names, local paths or auth headers.
    logger: opts.logger === false ? false : {
      level: cfg.mode === 'test' ? 'warn' : 'info',
      serializers: {
        req: (r) => ({ id: r.id, method: r.method, route: (r as { routeOptions?: { url?: string } }).routeOptions?.url ?? 'unmatched' }),
        res: (r) => ({ statusCode: r.statusCode }),
      },
    },
    genReqId: () => crypto.randomUUID(),
    bodyLimit: 64 * 1024,
    routerOptions: { maxParamLength: 100 },
    // Bound header size at the server.
    http: { maxHeaderSize: 16 * 1024 } as never,
    connectionTimeout: 0,
    requestTimeout: 120_000,
    trustProxy: false,
    return503OnClosing: true,
  })

  app.setErrorHandler((err, req, reply) => {
    const e = err as Error & { statusCode?: number; code?: string; validation?: unknown }
    let body: ApiErrorBody
    if (err instanceof AppError) {
      reply.code(err.status)
      body = { code: err.code, message: err.message, retryable: err.retryable, requestId: req.id, ...err.extra }
    } else if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      reply.code(e.statusCode)
      body = { code: e.statusCode === 413 ? 'too_large' : 'bad_request', message: 'The request was not valid.', retryable: false, requestId: req.id }
    } else {
      req.log.error({ err: { message: e.message, code: e.code } }, 'request failed')
      reply.code(500)
      body = { code: 'internal', message: 'Something went wrong on the gallery server.', retryable: true, requestId: req.id }
    }
    reply.header('Cache-Control', 'private, no-store')
    return reply.send(body)
  })

  registerSecurity(app, cfg)
  const transfers = new TransferService(db, cfg, layout, app.log)
  registerTransferRoutes(app, transfers, cfg)
  registerLibraryRoutes(app, db, cfg)
  registerMediaRoutes(app, db, layout)
  app.get('/api/health', async () => ({ ok: true }))

  const webRoot = cfg.webRoot ?? findWebRoot()
  if (webRoot) {
    await app.register(fastifyStatic, {
      root: webRoot, wildcard: false, index: false, dotfiles: 'deny', serveDotFiles: false,
      setHeaders: (res: { setHeader(k: string, v: string): void }, p: string) => {
        res.setHeader('Cache-Control', p.includes(`${path.sep}assets${path.sep}`) ? 'private, max-age=31536000, immutable' : 'private, no-cache')
      },
    } as never)
    const indexHtml = fs.readFileSync(path.join(webRoot, 'index.html'))
    app.get('/assets/*', async (req, reply) => reply.sendFile((req.params as { '*': string })['*'], path.join(webRoot, 'assets')))
    for (const f of fs.readdirSync(webRoot)) {
      if (f === 'index.html' || f === 'assets' || f.startsWith('.')) continue
      app.get(`/${f}`, async (_req, reply) => reply.sendFile(f))
    }
    app.setNotFoundHandler(async (req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) {
        reply.header('Cache-Control', 'private, no-cache')
        return reply.type('text/html; charset=utf-8').send(indexHtml)
      }
      reply.code(404)
      return { code: 'not_found', message: 'Not found.', retryable: false, requestId: req.id }
    })
  }
  return { app, transfers }
}

function findWebRoot(): string | null {
  const candidates = [path.resolve('dist/web')]
  for (const c of candidates) if (fs.existsSync(path.join(c, 'index.html'))) return c
  return null
}
