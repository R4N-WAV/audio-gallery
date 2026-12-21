import zlib from 'node:zlib'
import { promisify } from 'node:util'
import type { FastifyInstance } from 'fastify'
import type { Config } from './config.js'
import { bumpSeq, currentSeq, type DB } from './db.js'
import { AppError } from '../shared/errors.js'
import { SCHEMA_VERSION, type GalleryResponse, type NotesPage } from '../shared/dto.js'
import { isUuid, searchKey, validateNoteBody } from '../shared/text.js'
import { getDetail, getRevision, getSummary, getTrack, listSummaries, toNote, type JobRow } from './repo.js'
import { validatePatch } from './transfers.js'

const gzip = promisify(zlib.gzip)

function expectSeq(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) throw new AppError(400, 'bad_request', 'editSeq is required.')
  return raw
}
function needUuid(id: string, what = 'Track'): void { if (!isUuid(id)) throw new AppError(404, 'not_found', `${what} not found.`) }

export function registerLibraryRoutes(app: FastifyInstance, db: DB, cfg: Config): void {
  app.get('/api/gallery', async (req, reply) => {
    // seq and rows from one read transaction so the ETag matches the body.
    const snapshot = db.transaction(() => ({ seq: currentSeq(db), ...listSummaries(db) }))()
    const etag = `"g${snapshot.seq}"`
    reply.header('ETag', etag)
    reply.header('Vary', 'Accept-Encoding')
    if (req.headers['if-none-match'] === etag) { reply.code(304); return reply.send() }
    const body: GalleryResponse = {
      schema: SCHEMA_VERSION, seq: snapshot.seq, libraryZone: cfg.libraryZone, appName: cfg.appName,
      maxSourceBytes: cfg.maxSourceBytes, tracks: snapshot.tracks, rejected: snapshot.rejected,
    }
    const json = JSON.stringify(body)
    reply.type('application/json; charset=utf-8')
    if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')) && json.length > 1024) {
      reply.header('Content-Encoding', 'gzip')
      return reply.send(await gzip(json))
    }
    return reply.send(json)
  })

  app.get<{ Params: { id: string } }>('/api/tracks/:id', async (req) => {
    needUuid(req.params.id)
    const d = getDetail(db, req.params.id)
    if (!d) throw new AppError(404, 'not_found', 'Track not found.')
    return d
  })

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/tracks/:id', { bodyLimit: 8 * 1024 }, async (req) => {
    needUuid(req.params.id)
    const body = (req.body ?? {}) as Record<string, unknown>
    const editSeq = expectSeq(body.editSeq)
    const { editSeq: _drop, ...fields } = body
    void _drop
    const patch = validatePatch(fields)
    if (!Object.keys(patch).length) throw new AppError(400, 'bad_request', 'Nothing to change.')
    return db.transaction(() => {
      const t = getTrack(db, req.params.id)
      if (!t) throw new AppError(404, 'not_found', 'Track not found.')
      if (t.edit_seq !== editSeq) throw new AppError(409, 'stale_edit', 'This track was changed on another device.', false, { track: getSummary(db, t.id) })
      db.prepare(`UPDATE track SET title=coalesce(?,title), title_key=coalesce(?,title_key), gallery_ms=coalesce(?,gallery_ms),
        kind=coalesce(?,kind), edit_seq=edit_seq+1 WHERE id=?`)
        .run(patch.title ?? null, patch.title ? searchKey(patch.title) : null, patch.galleryMs ?? null, patch.kind ?? null, t.id)
      bumpSeq(db)
      return { track: getSummary(db, t.id) }
    }).immediate()
  })

  app.get<{ Params: { id: string }; Querystring: { after?: string; limit?: string } }>('/api/tracks/:id/notes', async (req): Promise<NotesPage> => {
    needUuid(req.params.id)
    if (!getTrack(db, req.params.id)) throw new AppError(404, 'not_found', 'Track not found.')
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 100) || 100))
    let rows: Parameters<typeof toNote>[0][]
    const after = req.query.after
    if (after) {
      const m = /^(\d+):([0-9a-f-]{36})$/.exec(after)
      if (!m) throw new AppError(400, 'bad_request', 'Invalid cursor.')
      rows = db.prepare(`SELECT * FROM note WHERE track_id=? AND (created_ms,id) > (?,?) ORDER BY created_ms, id LIMIT ?`)
        .all(req.params.id, Number(m[1]), m[2], limit + 1) as typeof rows
    } else {
      rows = db.prepare('SELECT * FROM note WHERE track_id=? ORDER BY created_ms, id LIMIT ?').all(req.params.id, limit + 1) as typeof rows
    }
    const more = rows.length > limit
    const notes = rows.slice(0, limit).map(toNote)
    const last = notes[notes.length - 1]
    return { notes, next: more && last ? `${last.createdMs}:${last.id}` : null }
  })

  app.post<{ Params: { id: string } }>('/api/tracks/:id/notes', { bodyLimit: 64 * 1024 }, async (req, reply) => {
    needUuid(req.params.id)
    const b = (req.body ?? {}) as Record<string, unknown>
    if (!isUuid(b.id)) throw new AppError(400, 'bad_request', 'Note id must be a UUID.')
    const body = validateNoteBody(b.body)
    if (!body) throw new AppError(400, 'bad_request', 'A note must be 1–8000 characters.')
    const revisionId = b.revisionId == null ? null : b.revisionId
    if (revisionId !== null && !isUuid(revisionId)) throw new AppError(400, 'bad_request', 'Invalid revision.')
    const noteId = b.id
    return db.transaction(() => {
      if (!getTrack(db, req.params.id)) throw new AppError(404, 'not_found', 'Track not found.')
      const prior = db.prepare('SELECT * FROM note WHERE id=?').get(noteId) as Parameters<typeof toNote>[0] | undefined
      if (prior) {
        if (prior.track_id === req.params.id && prior.body === body && prior.revision_id === revisionId) { reply.code(200); return toNote(prior) }
        throw new AppError(409, 'conflict', 'A different note already uses this id.')
      }
      if (revisionId) {
        const r = getRevision(db, revisionId)
        if (!r || r.track_id !== req.params.id) throw new AppError(400, 'bad_request', 'That version does not belong to this track.')
      }
      const created = Date.now()
      db.prepare('INSERT INTO note(id,track_id,revision_id,body,created_ms) VALUES(?,?,?,?,?)').run(noteId, req.params.id, revisionId, body, created)
      bumpSeq(db)
      reply.code(201)
      return toNote({ id: noteId, track_id: req.params.id, revision_id: revisionId, body, created_ms: created })
    }).immediate()
  })

  app.post<{ Params: { id: string } }>('/api/tracks/:id/restore', { bodyLimit: 4096 }, async (req) => {
    needUuid(req.params.id)
    const b = (req.body ?? {}) as Record<string, unknown>
    const editSeq = expectSeq(b.editSeq)
    if (!isUuid(b.revId)) throw new AppError(400, 'bad_request', 'revId required.')
    const revId = b.revId
    return db.transaction(() => {
      const t = getTrack(db, req.params.id)
      if (!t) throw new AppError(404, 'not_found', 'Track not found.')
      const r = getRevision(db, revId)
      if (!r || r.track_id !== t.id) throw new AppError(404, 'not_found', 'That version does not belong to this track.')
      if (r.phase !== 'ready' || r.candidate === 1) throw new AppError(409, 'not_eligible', 'Only a previously playable version can be restored.')
      if (t.edit_seq !== editSeq) throw new AppError(409, 'stale_edit', 'This track was changed on another device.', false, { track: getSummary(db, t.id) })
      if (t.current_rev === revId) return { track: getSummary(db, t.id) }
      db.prepare('UPDATE track SET current_rev=?, edit_seq=edit_seq+1 WHERE id=?').run(revId, t.id)
      db.prepare("INSERT INTO publication(track_id,rev_id,at_ms,reason) VALUES(?,?,?,'restore')").run(t.id, revId, Date.now())
      bumpSeq(db)
      return { track: getSummary(db, t.id) }
    }).immediate()
  })

  app.post<{ Params: { id: string } }>('/api/revisions/:id/retry', { bodyLimit: 1024 }, async (req) => {
    needUuid(req.params.id, 'Version')
    return db.transaction(() => {
      const r = getRevision(db, req.params.id)
      if (!r) throw new AppError(404, 'not_found', 'Version not found.')
      const job = db.prepare('SELECT * FROM job WHERE rev_id=?').get(r.id) as JobRow | undefined
      if (!['preview_failed', 'received'].includes(r.phase) || !job || job.state !== 'failed') {
        throw new AppError(409, 'not_eligible', 'Only a failed preparation can be retried.')
      }
      db.prepare("UPDATE job SET state='queued', attempts=0, next_ms=?, lease_id=NULL, lease_until_ms=NULL, error_code=NULL WHERE rev_id=? AND state='failed'").run(Date.now(), r.id)
      db.prepare("UPDATE revision SET phase=CASE WHEN phase='received' THEN 'received' ELSE 'verified' END, error_code=NULL, error_message=NULL WHERE id=?").run(r.id)
      bumpSeq(db)
      return { ok: true }
    }).immediate()
  })

  /** Resolve a candidate: publish (optionally with its staged edits) or dismiss. */
  app.post<{ Params: { id: string } }>('/api/tracks/:id/candidate', { bodyLimit: 4096 }, async (req) => {
    needUuid(req.params.id)
    const b = (req.body ?? {}) as Record<string, unknown>
    const editSeq = expectSeq(b.editSeq)
    const action = b.action
    if (action !== 'publish' && action !== 'dismiss') throw new AppError(400, 'bad_request', 'action must be publish or dismiss.')
    return db.transaction(() => {
      const t = getTrack(db, req.params.id)
      if (!t) throw new AppError(404, 'not_found', 'Track not found.')
      if (t.edit_seq !== editSeq) throw new AppError(409, 'stale_edit', 'This track was changed on another device.', false, { track: getSummary(db, t.id) })
      const c = db.prepare('SELECT * FROM revision WHERE track_id=? AND candidate=1').get(t.id) as ReturnType<typeof getRevision>
      if (!c) throw new AppError(404, 'not_found', 'There is no pending version.')
      const job = db.prepare('SELECT * FROM job WHERE rev_id=?').get(c.id) as JobRow
      const now = Date.now()
      if (action === 'dismiss') {
        if (['received', 'verified', 'encoding'].includes(c.phase)) throw new AppError(409, 'not_eligible', 'Wait for the version to finish preparing.')
        db.prepare("UPDATE revision SET candidate=0, phase=CASE WHEN phase='conflict' THEN 'ready' ELSE phase END WHERE id=?").run(c.id)
        db.prepare("UPDATE job SET state='dismissed' WHERE rev_id=?").run(c.id)
      } else {
        if (c.phase !== 'conflict') throw new AppError(409, 'not_eligible', 'This version is not ready to publish.')
        const patch = b.applyEdits === true && job.patch_json ? validatePatch(JSON.parse(job.patch_json)) : {}
        db.prepare(`UPDATE track SET current_rev=?, title=coalesce(?,title), title_key=coalesce(?,title_key),
          gallery_ms=coalesce(?,gallery_ms), kind=coalesce(?,kind), edit_seq=edit_seq+1 WHERE id=?`)
          .run(c.id, patch.title ?? null, patch.title ? searchKey(patch.title) : null, patch.galleryMs ?? null, patch.kind ?? null, t.id)
        db.prepare("UPDATE revision SET candidate=0, phase='ready' WHERE id=?").run(c.id)
        db.prepare("UPDATE job SET state='done' WHERE rev_id=?").run(c.id)
        db.prepare("INSERT INTO publication(track_id,rev_id,at_ms,reason) VALUES(?,?,?,'reapply')").run(t.id, c.id, now)
      }
      bumpSeq(db)
      return { track: getSummary(db, t.id) }
    }).immediate()
  })
}
