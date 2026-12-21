#!/usr/bin/env node
// Seeds N metadata-only tracks (no audio files) into a disposable root for list performance checks.
// Usage: node scripts/seed-metadata.mjs <root> <count>
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'

const [root, countRaw] = process.argv.slice(2)
if (!root || !countRaw) { console.error('usage: seed-metadata.mjs <root> <count>'); process.exit(2) }
const n = Number(countRaw)
fs.mkdirSync(path.join(root, 'db'), { recursive: true })
const db = new Database(path.join(root, 'db', 'gallery.sqlite'))
db.pragma('journal_mode=WAL'); db.pragma('foreign_keys=ON')
db.exec("CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_ms INTEGER NOT NULL) STRICT")
if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=1').get()) {
  db.exec(fs.readFileSync('migrations/001_init.sql', 'utf8'))
  db.prepare('INSERT INTO schema_migrations VALUES(1,?,?)').run('001_init.sql', Date.now())
}
const words = ['Hook', 'Beat', 'Demo', 'Mix', 'நிலா', 'Ærlig', 'Øving', 'Bass', 'Vox', 'Late night', 'Bus', 'Idea']
const t0 = Date.now()
db.transaction(() => {
  for (let i = 0; i < n; i++) {
    const id = crypto.randomUUID(), rev = crypto.randomUUID(), ms = t0 - i * 3_600_000
    const title = `${words[i % words.length]} ${words[(i * 7) % words.length]} ${i}`
    db.prepare('INSERT INTO track(id,title,title_key,kind,gallery_ms,added_ms,current_rev,edit_seq) VALUES(?,?,?,?,?,?,?,1)')
      .run(id, title, title.toLowerCase(), ['beat', 'demo', 'other', 'unclassified'][i % 4], ms, ms, rev)
    db.prepare(`INSERT INTO revision(id,track_id,source_name,format,bytes,sha256,created_ms,phase,sample_rate,channels,frames,duration_ms,preview_bytes,preview_sha256,recipe)
      VALUES(?,?,?,'wav',?,?,?,'ready',48000,2,?,?,?,?,?)`).run(rev, id, `${title}.wav`, 51_840_000, crypto.randomBytes(32).toString('hex'), ms,
      48000 * 180, 180_000 + i, 5_760_000, crypto.randomBytes(32).toString('hex'), JSON.stringify({ file: 'aac-v1.m4a' }))
  }
  db.prepare('UPDATE changes SET seq=seq+1').run()
})()
console.log(`Seeded ${n} tracks into ${root}`)
