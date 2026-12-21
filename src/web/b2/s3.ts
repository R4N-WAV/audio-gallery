import { presign, signRequest, uriEncode, type S3Credentials } from './sigv4'
import { regionOf, type StorageConfig } from './config'

export class StorageError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

export interface ListedObject { key: string; size: number; etag: string; lastModified: string }

function describe(status: number, code: string): string {
  if (status === 0) return 'Can’t reach your storage. Check the connection.'
  if (status === 401 || status === 403) return code === 'SignatureDoesNotMatch' ? 'The application key is not accepted. Reconnect this device with the correct key.' : 'The storage key isn’t allowed to do this. Check it has read and write access to the bucket.'
  if (status === 404 && code === 'NoSuchBucket') return 'That bucket doesn’t exist. Check the bucket name.'
  if (status === 503 || status === 429) return 'Storage is busy. Retrying shortly.'
  return `Storage answered ${status}${code ? ` (${code})` : ''}.`
}

export class S3Client {
  readonly creds: S3Credentials
  readonly scheme: string
  constructor(readonly cfg: StorageConfig) {
    this.creds = { accessKeyId: cfg.keyId, secretAccessKey: cfg.appKey, region: regionOf(cfg.endpoint) }
    this.scheme = cfg.scheme ?? 'https'
  }

  private path(key = '') { return `/${this.cfg.bucket}${key ? `/${key}` : ''}` }
  private url(key: string, query: Record<string, string> = {}) {
    // Exactly the encoding the signature uses, or keys with ( ) ! ' * would fail authentication.
    const qs = Object.keys(query).sort().map((k) => `${uriEncode(k)}=${uriEncode(query[k]!)}`).join('&')
    const encPath = uriEncode(this.path(key), true)
    return `${this.scheme}://${this.cfg.endpoint}${encPath}${qs ? `?${qs}` : ''}`
  }

  private async send(method: string, key: string, opts: { query?: Record<string, string>; body?: BodyInit; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response> {
    const headers = signRequest(this.creds, { method, host: this.cfg.endpoint, path: this.path(key), query: opts.query, headers: opts.headers })
    let res: Response
    try { res = await fetch(this.url(key, opts.query), { method, headers, body: opts.body, signal: opts.signal, cache: 'no-store' }) } catch (e) {
      if ((e as Error).name === 'AbortError') throw e
      throw new StorageError(0, 'network', describe(0, ''))
    }
    if (!res.ok) {
      let code = ''
      try { code = /<Code>([^<]+)<\/Code>/.exec(await res.text())?.[1] ?? '' } catch { /* body unreadable */ }
      throw new StorageError(res.status, code, describe(res.status, code))
    }
    return res
  }

  async putJson(key: string, value: unknown): Promise<void> {
    await this.send('PUT', key, { body: JSON.stringify(value), headers: { 'content-type': 'application/json' } })
  }
  async putBlob(key: string, blob: Blob, contentType: string): Promise<void> {
    await this.send('PUT', key, { body: blob, headers: { 'content-type': contentType } })
  }
  async getJson<T>(key: string): Promise<T> { return (await this.send('GET', key)).json() as Promise<T> }
  async getBlob(key: string): Promise<Blob> { return (await this.send('GET', key)).blob() }
  async delete(key: string): Promise<void> { await this.send('DELETE', key) }

  async list(prefix: string, startAfter?: string, max = 1000): Promise<{ objects: ListedObject[]; truncated: boolean }> {
    const query: Record<string, string> = { 'list-type': '2', prefix, 'max-keys': String(max) }
    if (startAfter) query['start-after'] = startAfter
    const xml = await (await this.send('GET', '', { query })).text()
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    const objects = [...doc.getElementsByTagName('Contents')].map((c) => ({
      key: c.getElementsByTagName('Key')[0]?.textContent ?? '',
      size: Number(c.getElementsByTagName('Size')[0]?.textContent ?? 0),
      etag: c.getElementsByTagName('ETag')[0]?.textContent ?? '',
      lastModified: c.getElementsByTagName('LastModified')[0]?.textContent ?? '',
    }))
    return { objects, truncated: doc.getElementsByTagName('IsTruncated')[0]?.textContent === 'true' }
  }

  /** Every key under a prefix after startAfter, paging as needed. */
  async listAll(prefix: string, startAfter?: string): Promise<ListedObject[]> {
    const all: ListedObject[] = []
    let after = startAfter
    for (;;) {
      const page = await this.list(prefix, after)
      all.push(...page.objects)
      if (!page.truncated || !page.objects.length) return all
      after = page.objects[page.objects.length - 1]!.key
    }
  }

  // Multipart upload: resumable, byte progress via XHR, parts listed from the body (no exposed ETag header needed).
  async createMultipart(key: string, contentType: string): Promise<string> {
    const xml = await (await this.send('POST', key, { query: { uploads: '' }, headers: { 'content-type': contentType } })).text()
    const id = /<UploadId>([^<]+)<\/UploadId>/.exec(xml)?.[1]
    if (!id) throw new StorageError(500, 'NoUploadId', 'Storage did not start the upload.')
    return id
  }

  async listParts(key: string, uploadId: string): Promise<{ partNumber: number; etag: string; size: number }[]> {
    const parts: { partNumber: number; etag: string; size: number }[] = []
    let marker = '0'
    for (;;) {
      const xml = await (await this.send('GET', key, { query: { uploadId, 'part-number-marker': marker } })).text()
      const doc = new DOMParser().parseFromString(xml, 'application/xml')
      for (const p of doc.getElementsByTagName('Part')) {
        parts.push({ partNumber: Number(p.getElementsByTagName('PartNumber')[0]?.textContent), etag: p.getElementsByTagName('ETag')[0]?.textContent ?? '',
          size: Number(p.getElementsByTagName('Size')[0]?.textContent ?? 0) })
      }
      if (doc.getElementsByTagName('IsTruncated')[0]?.textContent !== 'true') return parts
      marker = doc.getElementsByTagName('NextPartNumberMarker')[0]?.textContent ?? String(parts.length)
    }
  }

  uploadPart(key: string, uploadId: string, partNumber: number, body: Blob, onProgress: (n: number) => void, signal: AbortSignal): Promise<void> {
    const query = { partNumber: String(partNumber), uploadId }
    const headers = signRequest(this.creds, { method: 'PUT', host: this.cfg.endpoint, path: this.path(key), query })
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest()
      x.open('PUT', this.url(key, query))
      for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v)
      x.upload.onprogress = (e) => onProgress(e.loaded)
      x.onload = () => {
        if (x.status >= 200 && x.status < 300) resolve()
        else { const code = /<Code>([^<]+)<\/Code>/.exec(x.responseText)?.[1] ?? ''; reject(new StorageError(x.status, code, describe(x.status, code))) }
      }
      x.onerror = () => reject(new StorageError(0, 'network', describe(0, '')))
      x.ontimeout = () => reject(new StorageError(0, 'timeout', describe(0, '')))
      x.onabort = () => reject(new DOMException('aborted', 'AbortError'))
      signal.addEventListener('abort', () => x.abort(), { once: true })
      x.timeout = 300_000
      x.send(body)
    })
  }

  async completeMultipart(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<void> {
    const body = `<CompleteMultipartUpload>${parts.sort((a, b) => a.partNumber - b.partNumber)
      .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</ETag></Part>`).join('')}</CompleteMultipartUpload>`
    await this.send('POST', key, { query: { uploadId }, body, headers: { 'content-type': 'application/xml' } })
  }
  async abortMultipart(key: string, uploadId: string): Promise<void> { await this.send('DELETE', key, { query: { uploadId } }) }

  /** Presigned GET for <audio> and downloads; optional attachment filename. */
  signedUrl(key: string, opts: { expires?: number; downloadName?: string; contentType?: string } = {}): string {
    const query: Record<string, string> = {}
    if (opts.downloadName) {
      const ascii = opts.downloadName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
      query['response-content-disposition'] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(opts.downloadName)}`
    }
    if (opts.contentType) query['response-content-type'] = opts.contentType
    return presign(this.creds, { host: this.cfg.endpoint, path: this.path(key), expires: opts.expires ?? 6 * 3600, query, scheme: this.scheme })
  }
}
