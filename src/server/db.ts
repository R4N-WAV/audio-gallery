import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export type DB = Database.Database

export function findMigrationsDir(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, 'migrations')
    if (fs.existsSync(path.join(candidate, '001_init.sql'))) return candidate
    dir = path.dirname(dir)
  }
  throw new Error('migrations directory not found')
}

/** Every connection: foreign keys, WAL on local disk, FULL sync for committed metadata, busy timeout. */
export function openDb(file: string, opts: { readonly?: boolean } = {}): DB {
  const db = new Database(file, { readonly: opts.readonly ?? false, fileMustExist: false })
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  if (!opts.readonly) {
    const mode = db.pragma('journal_mode = WAL', { simple: true })
    if (mode !== 'wal' && file !== ':memory:') throw new Error(`could not enable WAL (got ${String(mode)})`)
    db.pragma('synchronous = FULL')
  }
  return db
}

function migrationFiles(dir: string): { version: number; name: string; sql: string }[] {
  return fs.readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort().map((name) => ({
    version: Number(name.slice(0, 3)), name, sql: fs.readFileSync(path.join(dir, name), 'utf8'),
  }))
}

function ensureMetaTable(db: DB) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_ms INTEGER NOT NULL) STRICT')
}

export function pendingMigrations(db: DB, dir = findMigrationsDir()): string[] {
  ensureMetaTable(db)
  const done = new Set(db.prepare('SELECT version FROM schema_migrations').pluck().all() as number[])
  return migrationFiles(dir).filter((m) => !done.has(m.version)).map((m) => m.name)
}

/** Idempotent: applies each pending file in its own transaction, recording it. */
export function migrate(db: DB, dir = findMigrationsDir()): string[] {
  ensureMetaTable(db)
  const done = new Set(db.prepare('SELECT version FROM schema_migrations').pluck().all() as number[])
  const applied: string[] = []
  for (const m of migrationFiles(dir)) {
    if (done.has(m.version)) continue
    db.transaction(() => {
      db.exec(m.sql)
      db.prepare('INSERT INTO schema_migrations(version,name,applied_ms) VALUES(?,?,?)').run(m.version, m.name, Date.now())
    }).immediate()
    applied.push(m.name)
  }
  const fk = db.pragma('foreign_key_check') as unknown[]
  if (fk.length) throw new Error('foreign_key_check failed after migration')
  return applied
}

export function bumpSeq(db: DB): number {
  return db.prepare('UPDATE changes SET seq = seq + 1 WHERE singleton = 1 RETURNING seq').pluck().get() as number
}
export function currentSeq(db: DB): number {
  return db.prepare('SELECT seq FROM changes WHERE singleton = 1').pluck().get() as number
}
