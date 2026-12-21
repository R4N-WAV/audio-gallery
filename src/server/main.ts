import fs from 'node:fs'
import path from 'node:path'
import { loadConfig, ConfigError } from './config.js'
import { openDb, migrate, pendingMigrations } from './db.js'
import { buildApp } from './app.js'

async function main() {
  let cfg
  try { cfg = loadConfig() } catch (e) {
    if (e instanceof ConfigError) { console.error(`Refusing to start: ${e.message}`); process.exit(78) }
    throw e
  }
  fs.mkdirSync(path.join(cfg.root, 'db'), { recursive: true, mode: 0o700 })
  const db = openDb(path.join(cfg.root, 'db', 'gallery.sqlite'))
  const pending = pendingMigrations(db)
  if (pending.length) {
    if (cfg.mode === 'production') {
      console.error(`Refusing to start: ${pending.length} pending migration(s): ${pending.join(', ')}. Back up, then run "npm run migrate".`)
      process.exit(78)
    }
    migrate(db)
  }
  const { app, transfers } = await buildApp(cfg, db)
  transfers.reconcile()
  await app.listen({ host: cfg.bindHost, port: cfg.port })
  app.log.info({ mode: cfg.mode, port: cfg.port }, 'audio gallery listening on loopback')
  const stop = async () => { await app.close(); db.close(); process.exit(0) }
  process.on('SIGTERM', stop); process.on('SIGINT', stop)
}
void main()
