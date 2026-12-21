import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig, ConfigError } from '../../src/server/config.js'
import { openDb, migrate, pendingMigrations } from '../../src/server/db.js'
import { buildApp } from '../../src/server/app.js'
import { startServer, upload, fixture, sha256, type TestServer } from '../helpers.js'
import { TransferService } from '../../src/server/transfers.js'
import { Layout } from '../../src/server/storage.js'
import type { TransferStatus } from '../../src/shared/dto.js'

/** Raw request so we can send repeated headers exactly. */
function raw(port: number, method: string, p: string, headers: [string, string][]): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: headers.flat() as unknown as http.OutgoingHttpHeaders }, (res) => {
      let body = ''; res.on('data', (c) => { body += c }); res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
    })
    req.on('error', reject); req.end()
  })
}

describe('production identity boundary', () => {
  let port = 0, close: () => Promise<void>, root = ''
  const ORIGIN = 'https://gallery.example-tailnet.ts.net'
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-prod-'))
    const cfg = loadConfig({ GALLERY_MODE: 'production', GALLERY_ROOT: root, APP_ORIGIN: ORIGIN, OWNER_LOGIN: 'owner@example.com', PORT: '4398' }, { webRoot: null })
    fs.mkdirSync(path.join(root, 'db'), { recursive: true })
    const db = openDb(path.join(root, 'db', 'gallery.sqlite')); migrate(db)
    const { app } = await buildApp(cfg, db, { logger: false })
    await app.listen({ host: '127.0.0.1', port: 0 })
    port = (app.server.address() as AddressInfo).port
    cfg.extraHosts.push(`127.0.0.1:${port}`)
    close = async () => { await app.close(); db.close(); fs.rmSync(root, { recursive: true, force: true }) }
  })
  afterAll(async () => close())
  const host: [string, string] = ['Host', 'gallery.example-tailnet.ts.net']
  it('allows the exact owner', async () => {
    const r = await raw(port, 'GET', '/api/gallery', [host, ['Tailscale-User-Login', 'owner@example.com']])
    expect(r.status).toBe(200)
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(r.headers['x-content-type-options']).toBe('nosniff')
    expect(r.headers['referrer-policy']).toBe('no-referrer')
    expect(r.headers['cache-control']).toBe('private, no-store')
  })
  it.each([
    ['absent', [], 401], ['different identity', [['Tailscale-User-Login', 'intruder@example.com']], 403],
    ['repeated', [['Tailscale-User-Login', 'owner@example.com'], ['Tailscale-User-Login', 'owner@example.com']], 401],
    ['malformed', [['Tailscale-User-Login', 'owner@example.com, x']], 401],
  ] as [string, [string, string][], number][])('denies %s identity before content, including media and ranges', async (_n, h, code) => {
    for (const p of ['/api/gallery', '/api/revisions/00000000-0000-4000-8000-000000000000/listen']) {
      const r = await raw(port, 'GET', p, [host, ['Range', 'bytes=0-1'], ...h])
      expect(r.status).toBe(code)
      expect(r.body).not.toMatch(/tracks/)
    }
  })
  it('refuses writes without exact Origin, marker header, or from cross-site fetches', async () => {
    const id: [string, string] = ['Tailscale-User-Login', 'owner@example.com']
    const ct: [string, string] = ['Content-Type', 'application/json']
    expect((await raw(port, 'POST', '/api/transfers', [host, id, ct, ['X-Gallery-Request', '1']])).status).toBe(403)
    expect((await raw(port, 'POST', '/api/transfers', [host, id, ct, ['Origin', 'https://evil.example'], ['X-Gallery-Request', '1']])).status).toBe(403)
    expect((await raw(port, 'POST', '/api/transfers', [host, id, ct, ['Origin', ORIGIN]])).status).toBe(403)
    expect((await raw(port, 'GET', '/api/gallery', [host, id, ['Sec-Fetch-Site', 'cross-site']])).status).toBe(403)
    expect((await raw(port, 'GET', '/api/gallery', [['Host', 'rebind.attacker.example'], id])).status).toBe(421)
  })
})

describe('configuration refusals', () => {
  const base = { GALLERY_ROOT: '/srv/x', APP_ORIGIN: 'https://g.example.ts.net', OWNER_LOGIN: 'me@example.com' }
  it.each([
    [{ OWNER_LOGIN: '' }], [{ OWNER_LOGIN: 'replace-with-exact-login' }], [{ APP_ORIGIN: 'http://g.example.ts.net' }],
    [{ BIND_HOST: '0.0.0.0' }], [{ GALLERY_ROOT: 'relative' }], [{ DEV_LOGIN: 'x' }],
  ])('production refuses %o', (o) => expect(() => loadConfig({ ...base, ...o })).toThrow(ConfigError))
  it('refuses development mode under NODE_ENV=production', () => {
    expect(() => loadConfig({ GALLERY_MODE: 'development', NODE_ENV: 'production', GALLERY_ROOT: '/tmp/x' })).toThrow(ConfigError)
  })
})

describe('migrations', () => {
  it('boots a blank volume and is safe to repeat', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-mig-'))
    const db = openDb(path.join(dir, 'g.sqlite'))
    expect(pendingMigrations(db)).toEqual(['001_init.sql'])
    expect(migrate(db)).toEqual(['001_init.sql'])
    expect(migrate(db)).toEqual([])
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal')
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    db.close(); fs.rmSync(dir, { recursive: true })
  })
})

describe('delivery and recovery', () => {
  let s: TestServer
  beforeAll(async () => { s = await startServer() })
  afterAll(async () => s.close())

  it('serves 200/206/416/HEAD with exact lengths; ignores multi-range and failed If-Range', async () => {
    const { finish } = await upload(s, fixture('pcm16-44k1-mono.wav'))
    const rev = (await finish!.json() as TransferStatus).result!.revId
    await s.drain()
    const u = `/api/revisions/${rev}/listen`
    const full = await s.req(u)
    const n = Number(full.headers.get('content-length'))
    expect(full.status).toBe(200); expect(full.headers.get('accept-ranges')).toBe('bytes')
    expect(full.headers.get('content-encoding')).toBeNull()
    expect((await full.arrayBuffer()).byteLength).toBe(n)
    const head = await s.req(u, { method: 'HEAD', headers: { range: 'bytes=0-1' } })
    expect(head.status).toBe(200); expect(Number(head.headers.get('content-length'))).toBe(n)
    const r416 = await s.req(u, { headers: { range: `bytes=${n}-` } })
    expect(r416.status).toBe(416); expect(r416.headers.get('content-range')).toBe(`bytes */${n}`)
    expect((await s.req(u, { headers: { range: 'bytes=0-1,4-5' } })).status).toBe(200)
    const etag = full.headers.get('etag')!
    expect((await s.req(u, { headers: { range: 'bytes=0-1', 'if-range': '"nope"' } })).status).toBe(200)
    const ok = await s.req(u, { headers: { range: 'bytes=0-1', 'if-range': etag } })
    expect(ok.status).toBe(206); expect(ok.headers.get('content-length')).toBe('2')
    // Aborted request does not break the server.
    const ac = new AbortController()
    const p = s.req(u, { signal: ac.signal }).catch(() => null); ac.abort(); await p
    expect((await s.req('/api/health')).status).toBe(200)
  })

  it('recovers when the process dies after publishing the original but before the DB commit', async () => {
    const data = fs.readFileSync(fixture('pcm24-48k-stereo.wav'))
    // Upload all chunks, then simulate: original published, DB transaction never ran.
    const key = crypto.randomUUID()
    const st = await (await s.req('/api/transfers', { json: { requestKey: key, filename: 'Crash point.wav', size: data.length, lastModified: 1, intent: { kind: 'new' } } })).json() as TransferStatus
    for (let i = 0; i * st.chunkBytes < data.length; i++) {
      const part = data.subarray(i * st.chunkBytes, (i + 1) * st.chunkBytes)
      await s.req(`/api/transfers/${st.id}/chunks/${i}`, { method: 'PUT', body: new Uint8Array(part), headers: { 'content-type': 'application/octet-stream', 'x-chunk-offset': String(i * st.chunkBytes), 'x-chunk-sha256': sha256(part) } })
    }
    const reserved = s.db.prepare('SELECT reserved_rev FROM transfer WHERE id=?').pluck().get(st.id) as string
    const shard = reserved.replace(/-/g, '').slice(0, 2)
    const dir = path.join(s.root, 'originals', shard, reserved)
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'source.wav'), data)
    s.db.prepare("UPDATE transfer SET state='assembling' WHERE id=?").run(st.id)
    fs.writeFileSync(path.join(s.root, 'staging', st.id, '99.chunk'), 'disk ahead of db')
    // "Restart": reconcile, then the client retries finish.
    new TransferService(s.db, s.cfg, new Layout(s.root), { warn() {}, error() {} }).reconcile()
    expect(fs.existsSync(path.join(s.root, 'staging', st.id, '99.chunk'))).toBe(false)
    expect(s.db.prepare('SELECT state FROM transfer WHERE id=?').pluck().get(st.id)).toBe('open')
    const fin = await s.req(`/api/transfers/${st.id}/finish`, { json: { sha256: sha256(data) } })
    expect(fin.status).toBe(202)
    const res = (await fin.json() as TransferStatus).result!
    expect(res.revId).toBe(reserved)
    expect(s.db.prepare("SELECT count(*) FROM track WHERE title='Crash point'").pluck().get()).toBe(1)
  })
})
