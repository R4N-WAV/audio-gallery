import fs from 'node:fs'
import path from 'node:path'
import { loadConfig } from './config.js'
import { openDb, migrate, pendingMigrations } from './db.js'

const cfg = loadConfig()
fs.mkdirSync(path.join(cfg.root, 'db'), { recursive: true, mode: 0o700 })
const db = openDb(path.join(cfg.root, 'db', 'gallery.sqlite'))
const pending = pendingMigrations(db)
if (!pending.length) console.log('Database is up to date.')
else if (process.argv.includes('--dry-run')) console.log(`Pending: ${pending.join(', ')}`)
else console.log(`Applied: ${migrate(db).join(', ')}`)
db.close()
