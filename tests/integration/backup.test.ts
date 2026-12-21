import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../../src/server/config.js'
import { openDb } from '../../src/server/db.js'
import { buildApp } from '../../src/server/app.js'
import { Layout } from '../../src/server/storage.js'
import { claim, processJob, requeueMissingPreviews } from '../../src/worker/jobs.js'
import { startServer, upload, fixture, sha256, type TestServer } from '../helpers.js'
import type { GalleryResponse, TransferStatus } from '../../src/shared/dto.js'
import type { AddressInfo } from 'node:net'

let s: TestServer
const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-backup-'))
const restoreRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-restore-')), 'root')
beforeAll(async () => { s = await startServer() })
afterAll(async () => { await s.close(); fs.rmSync(dest, { recursive: true, force: true }) })

describe('backup and restore drill', () => {
  it('snapshots while live, restores into a fresh root, regenerates previews and matches bytes', async () => {
    const { finish } = await upload(s, fixture('pcm24-48k-stereo.wav'), { name: 'Keep forever.wav' })
    const { trackId, revId } = (await finish!.json() as TransferStatus).result!
    await s.drain()
    await s.req(`/api/tracks/${trackId}/notes`, { json: { id: crypto.randomUUID(), body: 'Keep this second harmony' } })

    const out = JSON.parse(execFileSync('node', ['ops/backup.mjs', s.root, dest]).toString())
    expect(out).toMatchObject({ ok: true, originals: 1 })
    // Second run shares the unchanged original.
    execFileSync('node', ['ops/backup.mjs', s.root, dest])
    expect(fs.readdirSync(path.join(dest, 'originals'))).toEqual([`${revId}.wav`])

    const r = JSON.parse(execFileSync('node', ['ops/restore.mjs', dest, restoreRoot]).toString())
    expect(r).toMatchObject({ ok: true, tracks: 1, notes: 1, originals: 1 })
    expect(() => execFileSync('node', ['ops/restore.mjs', dest, restoreRoot], { stdio: 'pipe' })).toThrow()

    // Start on a private test port; the worker regenerates the missing listening copy.
    const cfg = loadConfig({ GALLERY_MODE: 'test', GALLERY_ROOT: restoreRoot, PORT: '4399', MIN_FREE_BYTES: '0' }, { webRoot: null })
    const db = openDb(path.join(restoreRoot, 'db', 'gallery.sqlite'))
    const layout = new Layout(restoreRoot)
    expect(requeueMissingPreviews(db, layout)).toBe(1)
    const ctx = { db, layout, log: () => undefined, limits: { maxDurationSeconds: 3600, deadlineMs: 60_000, sandbox: 'unshare' as const } }
    for (let j = claim(db); j; j = claim(db)) await processJob(ctx, j)
    const { app } = await buildApp(cfg, db, { logger: false })
    await app.listen({ host: '127.0.0.1', port: 0 })
    const port = (app.server.address() as AddressInfo).port
    cfg.extraHosts.push(`127.0.0.1:${port}`)
    const base = `http://127.0.0.1:${port}`
    const g = await (await fetch(`${base}/api/gallery`)).json() as GalleryResponse
    expect(g.tracks).toHaveLength(1)
    expect(g.tracks[0]).toMatchObject({ title: 'Keep forever', noteCount: 1, phase: 'ready' })
    const orig = Buffer.from(await (await fetch(`${base}/api/revisions/${revId}/original`)).arrayBuffer())
    expect(sha256(orig)).toBe(sha256(fs.readFileSync(fixture('pcm24-48k-stereo.wav'))))
    const seekRes = await fetch(`${base}/api/revisions/${revId}/listen`, { headers: { range: 'bytes=1000-1999' } })
    expect(seekRes.status).toBe(206)
    await app.close(); db.close()
  })
})
