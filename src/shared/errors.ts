export type ErrorCode =
  | 'unauthenticated' | 'forbidden' | 'bad_origin' | 'bad_request' | 'not_found'
  | 'stale_edit' | 'conflict' | 'offset_mismatch' | 'digest_mismatch' | 'key_reused'
  | 'too_large' | 'insufficient_storage' | 'expired' | 'unsupported_media'
  | 'invalid_media' | 'pending_candidate' | 'not_eligible' | 'internal'

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly retryable = false,
    public readonly extra: Record<string, unknown> = {},
  ) { super(message) }
}
