#!/usr/bin/env node
/**
 * Restore into a FRESH root with services stopped. Verifies manifest hashes, SQLite integrity_check and
 * foreign_key_check, and that every verified revision's original exists with the right digest. Resets
 * transient jobs/transfers; the worker regenerates missing listening copies on start.
 *
 * Usage: node ops/restore.mjs <backup-destination> <new-empty-root> [snapshot-stamp]
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'

const [dest, root, stampArg] = process.argv.slice(2)
if (!dest || !root) { console.error('usage: restore.mjs <backup-destination> <new-root> [stamp]'); process.exit(2) }
if (fs.existsSync(root) && fs.readdirSync(root).length) { console.error('Refusing: restore target must be empty.'); process.exit(1) }
const stamp = stampArg ?? fs.readFileSync(path.join(dest, 'LATEST'), 'utf8').trim()
const snapDir = path.join(dest, 'snapshots', stamp)
const manifest = JSON.parse(fs.readFileSync(path.join(snapDir, 'manifest.json'), 'utf8'))
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
for (const e of manifest.entries) {
  const p = path.join(dest, e.file)
  if (sha(p) !== e.sha256) throw new Error(`manifest mismatch for ${e.file}`)
}
for (const d of ['db', 'originals', 'listen', 'staging', 'work', 'orphans']) fs.mkdirSync(path.join(root, d), { recursive: true, mode: 0o700 })
const dbFile = path.join(root, 'db', 'gallery.sqlite')
fs.copyFileSync(path.join(snapDir, 'gallery.sqlite'), dbFile)
const db = new Database(dbFile)
db.pragma('foreign_keys=ON')
if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('integrity_check failed')
if (db.pragma('foreign_key_check').length) throw new Error('foreign_key_check failed')
let restored = 0
for (const e of manifest.entries.filter((x) => x.revId)) {
  const shard = e.revId.replace(/-/g, '').slice(0, 2)
  const dir = path.join(root, 'originals', shard, e.revId)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const target = path.join(dir, 'source.wav')
  fs.copyFileSync(path.join(dest, e.file), target)
  fs.chmodSync(target, 0o440)
  if (sha(target) !== e.sha256) throw new Error(`restored original ${e.revId} mismatch`)
  restored++
}
const missing = db.prepare("SELECT id FROM revision WHERE phase IN ('verified','encoding','ready','preview_failed','conflict')").pluck().all()
  .filter((id) => !fs.existsSync(path.join(root, 'originals', id.replace(/-/g, '').slice(0, 2), id, 'source.wav')))
if (missing.length) throw new Error(`${missing.length} verified revisions have no original`)
db.transaction(() => {
  db.prepare("UPDATE job SET state='queued', lease_id=NULL, lease_until_ms=NULL, next_ms=0 WHERE state='running'").run()
  db.prepare("UPDATE transfer SET state='expired', reserved_bytes=0 WHERE state IN ('open','assembling')").run()
  db.prepare('DELETE FROM chunk').run()
  db.prepare('UPDATE changes SET seq=seq+1').run()
})()
const counts = { tracks: db.prepare('SELECT count(*) FROM track').pluck().get(), notes: db.prepare('SELECT count(*) FROM note').pluck().get(), originals: restored }
db.pragma('journal_mode=WAL'); db.close()
console.log(JSON.stringify({ ok: true, root, stamp, ...counts }))
