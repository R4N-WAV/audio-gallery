import fs from 'node:fs'
import path from 'node:path'
import { loadConfig, ConfigError } from '../server/config.js'
import { openDb, pendingMigrations } from '../server/db.js'
import { Layout } from '../server/storage.js'
import { claim, processJob, requeueMissingPreviews, type WorkerContext } from './jobs.js'
import { ffmpegBuild } from './pipeline.js'

async function main() {
  let cfg
  try { cfg = loadConfig() } catch (e) {
    if (e instanceof ConfigError) { console.error(`Refusing to start worker: ${e.message}`); process.exit(78) }
    throw e
  }
  const layout = new Layout(cfg.root)
  layout.ensure()
  const db = openDb(layout.dbFile)
  while (pendingMigrations(db).length) {
    console.error('Worker waiting for migrations to be applied…')
    await new Promise((r) => setTimeout(r, 5000))
  }
  // Single worker owns work/: remove stale attempt workspaces.
  for (const d of fs.readdirSync(path.join(cfg.root, 'work'))) fs.rmSync(path.join(cfg.root, 'work', d), { recursive: true, force: true })
  const log = (msg: string, o: object = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...o }))
  log('worker starting', { ffmpeg: ffmpegBuild(), sandbox: cfg.decoderSandbox })
  const requeued = requeueMissingPreviews(db, layout)
  if (requeued) log('requeued missing listening copies', { count: requeued })
  const ctx: WorkerContext = {
    db, layout, log,
    limits: { maxDurationSeconds: cfg.maxDurationSeconds, deadlineMs: cfg.encodeDeadlineSeconds * 1000, sandbox: cfg.decoderSandbox },
  }
  let stopping = false
  const active = new Set<Promise<void>>()
  process.on('SIGTERM', () => { stopping = true }); process.on('SIGINT', () => { stopping = true })
  while (!stopping) {
    if (active.size < cfg.encoderConcurrency) {
      const job = claim(db)
      if (job) {
        const p = processJob(ctx, job).catch((e: unknown) => log('job crashed', { err: (e as Error).message }))
        active.add(p); void p.finally(() => active.delete(p))
        continue
      }
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  await Promise.all(active)
  db.close()
}
void main()
