import type { DB } from './db.js'
import type {
  CandidateSummary, Kind, NoteDto, PatchFields, Phase, RejectedSummary, RevisionDescriptor, TrackDetail, TrackSummary,
} from '../shared/dto.js'

export interface TrackRow {
  id: string; title: string; title_key: string; kind: Kind; gallery_ms: number; added_ms: number
  current_rev: string; edit_seq: number
}
export interface RevisionRow {
  id: string; track_id: string; source_name: string; format: string; bytes: number; sha256: string
  created_ms: number; phase: Phase; sample_rate: number | null; channels: number | null; frames: number | null
  duration_ms: number | null; preview_bytes: number | null; preview_sha256: string | null; recipe: string | null
  candidate: number; warnings: string; error_code: string | null; error_message: string | null
}
export interface JobRow {
  rev_id: string; state: string; attempts: number; next_ms: number; lease_until_ms: number | null
  lease_id: string | null; expected_seq: number | null; patch_json: string | null; error_code: string | null
}

const SUMMARY_SQL = `
SELECT t.*, r.phase, r.duration_ms, r.bytes, r.source_name, r.format, r.sample_rate, r.channels,
       r.warnings, r.error_code, r.error_message,
       (SELECT count(*) FROM note n WHERE n.track_id = t.id) AS note_count,
       c.id AS c_id, c.phase AS c_phase, c.source_name AS c_source_name, c.bytes AS c_bytes,
       c.duration_ms AS c_duration_ms, c.error_code AS c_error_code, c.error_message AS c_error_message
FROM track t
JOIN revision r ON r.id = t.current_rev
LEFT JOIN revision c ON c.track_id = t.id AND c.candidate = 1`

type SummaryRow = TrackRow & {
  phase: Phase; duration_ms: number | null; bytes: number; source_name: string; format: string
  sample_rate: number | null; channels: number | null; warnings: string; error_code: string | null; error_message: string | null
  note_count: number; c_id: string | null; c_phase: Phase | null; c_source_name: string | null; c_bytes: number | null
  c_duration_ms: number | null; c_error_code: string | null; c_error_message: string | null
}

function toSummary(r: SummaryRow): TrackSummary {
  const candidate: CandidateSummary | null = r.c_id ? {
    revId: r.c_id, phase: r.c_phase!, sourceName: r.c_source_name!, bytes: r.c_bytes!,
    durationMs: r.c_duration_ms, errorCode: r.c_error_code, errorMessage: r.c_error_message,
  } : null
  return {
    id: r.id, title: r.title, kind: r.kind, galleryMs: r.gallery_ms, addedMs: r.added_ms, editSeq: r.edit_seq,
    currentRev: r.current_rev, phase: r.phase, durationMs: r.duration_ms, size: r.bytes, sourceName: r.source_name,
    format: r.format, sampleRate: r.sample_rate, channels: r.channels, noteCount: r.note_count,
    warnings: JSON.parse(r.warnings) as string[], errorMessage: r.error_message, candidate,
  }
}

export function listSummaries(db: DB): { tracks: TrackSummary[]; rejected: RejectedSummary[] } {
  const rows = db.prepare(`${SUMMARY_SQL} ORDER BY t.gallery_ms DESC, t.added_ms DESC, t.id DESC`).all() as SummaryRow[]
  const tracks: TrackSummary[] = []
  const rejected: RejectedSummary[] = []
  for (const r of rows) {
    if (r.phase === 'rejected') {
      rejected.push({ trackId: r.id, revId: r.current_rev, sourceName: r.source_name, bytes: r.bytes, createdMs: r.added_ms,
        errorCode: r.error_code ?? 'invalid_media', errorMessage: r.error_message ?? 'The file could not be used.' })
    } else tracks.push(toSummary(r))
  }
  return { tracks, rejected: rejected.slice(0, 50) }
}

export function getSummary(db: DB, id: string): TrackSummary | null {
  const r = db.prepare(`${SUMMARY_SQL} WHERE t.id = ?`).get(id) as SummaryRow | undefined
  return r ? toSummary(r) : null
}

export function getTrack(db: DB, id: string): TrackRow | null {
  return (db.prepare('SELECT * FROM track WHERE id = ?').get(id) as TrackRow | undefined) ?? null
}
export function getRevision(db: DB, id: string): RevisionRow | null {
  return (db.prepare('SELECT * FROM revision WHERE id = ?').get(id) as RevisionRow | undefined) ?? null
}

export function getDetail(db: DB, id: string): TrackDetail | null {
  return db.transaction(() => {
    const track = getSummary(db, id)
    if (!track) return null
    const revs = db.prepare('SELECT * FROM revision WHERE track_id = ? ORDER BY created_ms DESC, id').all(id) as RevisionRow[]
    const pubs = db.prepare('SELECT rev_id, at_ms, reason FROM publication WHERE track_id = ? ORDER BY at_ms').all(id) as
      { rev_id: string; at_ms: number; reason: string }[]
    const revisions: RevisionDescriptor[] = revs.map((r) => {
      const mine = pubs.filter((p) => p.rev_id === r.id)
      const restored = mine.filter((p) => p.reason === 'restore')
      return {
        id: r.id, sourceName: r.source_name, format: r.format, bytes: r.bytes, sha256: r.sha256, createdMs: r.created_ms,
        phase: r.phase, sampleRate: r.sample_rate, channels: r.channels, durationMs: r.duration_ms,
        isCurrent: r.id === track.currentRev, isCandidate: r.candidate === 1,
        publishedMs: mine.find((p) => p.reason !== 'restore')?.at_ms ?? null,
        restoredMs: restored.length ? restored[restored.length - 1]!.at_ms : null,
        errorCode: r.error_code, errorMessage: r.error_message, warnings: JSON.parse(r.warnings) as string[],
      }
    })
    let candidatePatch: PatchFields | null = null, candidateBaseSeq: number | null = null
    if (track.candidate) {
      const job = db.prepare('SELECT * FROM job WHERE rev_id = ?').get(track.candidate.revId) as JobRow | undefined
      if (job) { candidatePatch = job.patch_json ? JSON.parse(job.patch_json) as PatchFields : {}; candidateBaseSeq = job.expected_seq }
    }
    return { track, revisions, candidatePatch, candidateBaseSeq }
  })()
}

export function toNote(r: { id: string; track_id: string; revision_id: string | null; body: string; created_ms: number }): NoteDto {
  return { id: r.id, trackId: r.track_id, revisionId: r.revision_id, body: r.body, createdMs: r.created_ms }
}
