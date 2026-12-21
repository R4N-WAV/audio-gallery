/** Wire contracts shared by server, worker and browser. Schema version bumps on breaking change. */
export const SCHEMA_VERSION = 1

export type Kind = 'unclassified' | 'beat' | 'demo' | 'other'
export const KINDS: readonly Kind[] = ['unclassified', 'beat', 'demo', 'other']

export type Phase =
  | 'received' | 'verified' | 'encoding' | 'ready'
  | 'rejected' | 'preview_failed' | 'conflict'

export interface CandidateSummary {
  revId: string
  phase: Phase
  sourceName: string
  bytes: number
  durationMs: number | null
  errorCode: string | null
  errorMessage: string | null
}

export interface TrackSummary {
  id: string
  title: string
  kind: Kind
  galleryMs: number
  addedMs: number
  editSeq: number
  currentRev: string
  /** Phase of the current revision. Rejected tracks are listed separately. */
  phase: Phase
  durationMs: number | null
  size: number
  sourceName: string
  format: string
  sampleRate: number | null
  channels: number | null
  noteCount: number
  warnings: string[]
  errorMessage: string | null
  candidate: CandidateSummary | null
}

export interface RejectedSummary {
  trackId: string
  revId: string
  sourceName: string
  bytes: number
  createdMs: number
  errorCode: string
  errorMessage: string
}

export interface GalleryResponse {
  schema: number
  seq: number
  libraryZone: string
  appName: string
  maxSourceBytes: number
  tracks: TrackSummary[]
  rejected: RejectedSummary[]
}

export interface RevisionDescriptor {
  id: string
  sourceName: string
  format: string
  bytes: number
  sha256: string
  createdMs: number
  phase: Phase
  sampleRate: number | null
  channels: number | null
  durationMs: number | null
  isCurrent: boolean
  isCandidate: boolean
  publishedMs: number | null
  restoredMs: number | null
  errorCode: string | null
  errorMessage: string | null
  warnings: string[]
}

export interface PatchFields { title?: string; galleryMs?: number; kind?: Kind }

export interface TrackDetail {
  track: TrackSummary
  revisions: RevisionDescriptor[]
  /** Metadata patch staged with an unfinished or conflicting candidate. */
  candidatePatch: PatchFields | null
  candidateBaseSeq: number | null
}

export interface NoteDto {
  id: string
  trackId: string
  revisionId: string | null
  body: string
  createdMs: number
}

export interface NotesPage { notes: NoteDto[]; next: string | null }

export type TransferIntent =
  | { kind: 'new' }
  | { kind: 'replace'; trackId: string; baseSeq: number; patch: PatchFields }

export interface CreateTransferBody {
  requestKey: string
  filename: string
  size: number
  lastModified: number
  sourceDigest?: string
  intent: TransferIntent
}

export type TransferState = 'open' | 'assembling' | 'committed' | 'rejected' | 'cancelled' | 'expired'

export interface TransferStatus {
  id: string
  state: TransferState
  chunkBytes: number
  offset: number
  expectedBytes: number
  expiresMs: number
  chunks: { index: number; sha256: string }[]
  result: { trackId: string; revId: string } | null
  reason: { code: string; message: string } | null
}

export interface ApiErrorBody { code: string; message: string; retryable: boolean; requestId: string }
