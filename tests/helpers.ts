import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { loadConfig, type Config } from '../src/server/config.js'
import { openDb, migrate, type DB } from '../src/server/db.js'
import { buildApp } from '../src/server/app.js'
import { Layout } from '../src/server/storage.js'
import { claim, processJob, type WorkerContext } from '../src/worker/jobs.js'
import type { TransferStatus } from '../src/shared/dto.js'

export const FIX = path.resolve('tests/fixtures/generated')
export const fixture = (n: string) => path.join(FIX, n)

export interface TestServer {
  url: string; cfg: Config; db: DB; root: string; ctx: WorkerContext
  close(): Promise<void>
  /** Run the worker until no job is runnable. */
  drain(): Promise<number>
  req(p: string, init?: RequestInit & { json?: unknown }): Promise<Response>
}

export async function startServer(overrides: Partial<Config> = {}, env: Record<string, string> = {}): Promise<TestServer> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-test-'))
  const cfg = loadConfig({ GALLERY_MODE: 'test', GALLERY_ROOT: root, PORT: '4399', MIN_FREE_BYTES: '0', CHUNK_BYTES: String(256 * 1024), ...env },
    { webRoot: null, ...overrides })
  const layout = new Layout(root); layout.ensure()
  const db = openDb(layout.dbFile)
  migrate(db)
  const { app } = await buildApp(cfg, db, { logger: false })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const port = (app.server.address() as AddressInfo).port
  const url = `http://127.0.0.1:${port}`
  cfg.appOrigin = url
  cfg.extraHosts.push(`127.0.0.1:${port}`)
  const ctx: WorkerContext = { db, layout, log: () => undefined, limits: { maxDurationSeconds: cfg.maxDurationSeconds, deadlineMs: 60_000, sandbox: 'unshare' } }
  return {
    url, cfg, db, root, ctx,
    async close() { await app.close(); db.close(); fs.rmSync(root, { recursive: true, force: true }) },
    async drain() {
      let n = 0
      for (let job = claim(db); job; job = claim(db)) { await processJob(ctx, job); n++ }
      return n
    },
    req(p, init = {}) {
      const headers = new Headers(init.headers)
      const method = (init.method ?? (init.json !== undefined ? 'POST' : 'GET')).toUpperCase()
      if (method !== 'GET' && method !== 'HEAD') { headers.set('origin', url); headers.set('x-gallery-request', '1') }
      let body = init.body
      if (init.json !== undefined) { headers.set('content-type', 'application/json'); body = JSON.stringify(init.json) }
      return fetch(url + p, { ...init, method, headers, body })
    },
  }
}

export const sha256 = (b: Buffer | Uint8Array) => crypto.createHash('sha256').update(b).digest('hex')

/** Upload through the real protocol, as the browser does. */
export async function upload(s: TestServer, file: string, opts: { name?: string; intent?: unknown; requestKey?: string; sendDigest?: boolean } = {}) {
  const data = fs.readFileSync(file)
  const requestKey = opts.requestKey ?? crypto.randomUUID()
  const create = await s.req('/api/transfers', { json: {
    requestKey, filename: opts.name ?? path.basename(file), size: data.length, lastModified: Date.now(),
    intent: opts.intent ?? { kind: 'new' },
  } })
  if (!create.ok) return { create, status: null as TransferStatus | null, finish: null as Response | null }
  const st = await create.json() as TransferStatus
  const C = st.chunkBytes
  for (let i = st.offset / C; i * C < data.length; i++) {
    const part = data.subarray(i * C, Math.min(data.length, (i + 1) * C))
    const r = await s.req(`/api/transfers/${st.id}/chunks/${i}`, { method: 'PUT', body: new Uint8Array(part),
      headers: { 'content-type': 'application/octet-stream', 'x-chunk-offset': String(i * C), 'x-chunk-sha256': sha256(part) } })
    if (!r.ok) throw new Error(`chunk ${i} failed ${r.status} ${await r.text()}`)
  }
  const finish = await s.req(`/api/transfers/${st.id}/finish`, { json: opts.sendDigest === false ? {} : { sha256: sha256(data) } })
  return { create, status: st, finish }
}
