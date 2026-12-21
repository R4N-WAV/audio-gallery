import type { ApiErrorBody } from '../shared/dto'

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: ApiErrorBody & Record<string, unknown>) { super(body.message) }
  get code() { return this.body.code }
  get retryable() { return this.body.retryable }
}
export class NetworkError extends Error { constructor() { super('The gallery server could not be reached.') } }

export const WRITE_HEADERS = { 'X-Gallery-Request': '1' }

async function parseError(res: Response): Promise<ApiError> {
  let body: ApiErrorBody & Record<string, unknown>
  try { body = await res.json() } catch {
    body = { code: 'internal', message: `The server answered ${res.status}.`, retryable: res.status >= 500, requestId: '' }
  }
  return new ApiError(res.status, body)
}

export async function api<T>(path: string, init: { method?: string; json?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const method = init.method ?? (init.json !== undefined ? 'POST' : 'GET')
  const headers: Record<string, string> = method === 'GET' ? {} : { ...WRITE_HEADERS }
  if (init.json !== undefined) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(path, { method, headers, body: init.json !== undefined ? JSON.stringify(init.json) : undefined, credentials: 'same-origin', signal: init.signal })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new NetworkError()
  }
  if (!res.ok) throw await parseError(res)
  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}

export const listenUrl = (revId: string) => `/api/revisions/${revId}/listen`
export const originalUrl = (revId: string) => `/api/revisions/${revId}/original`
export const uuid = () => crypto.randomUUID()
