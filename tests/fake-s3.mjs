// In-memory S3-compatible server for tests: path-style buckets, multipart, ranges, CORS,
// and independent SigV4 verification (header and query auth) using node:crypto.
import crypto from 'node:crypto'
import http from 'node:http'

const enc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest()
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')

export function startFakeS3({ port = 0, bucket, keyId, secret, region = 'us-east-1' }) {
  const objects = new Map() // key -> { body: Buffer, type }
  const uploads = new Map() // uploadId -> { key, type, parts: Map<n, Buffer> }
  const stats = { requests: 0, badSignatures: 0, delayMs: 0 } // delayMs imitates distance to real storage

  function verify(req, url) {
    const q = [...url.searchParams.entries()]
    const presigned = url.searchParams.get('X-Amz-Signature')
    let given, signedHeaders, cred, amz, payload
    if (presigned) {
      given = presigned; signedHeaders = url.searchParams.get('X-Amz-SignedHeaders'); cred = url.searchParams.get('X-Amz-Credential')
      amz = url.searchParams.get('X-Amz-Date'); payload = 'UNSIGNED-PAYLOAD'
      const exp = Number(url.searchParams.get('X-Amz-Expires'))
      const t = Date.UTC(+amz.slice(0, 4), +amz.slice(4, 6) - 1, +amz.slice(6, 8), +amz.slice(9, 11), +amz.slice(11, 13), +amz.slice(13, 15))
      if (Date.now() > t + exp * 1000) return false
    } else {
      const m = /^AWS4-HMAC-SHA256 Credential=([^,]+), SignedHeaders=([^,]+), Signature=([0-9a-f]+)$/.exec(req.headers.authorization ?? '')
      if (!m) return false
      ;[, cred, signedHeaders, given] = m; amz = req.headers['x-amz-date']; payload = req.headers['x-amz-content-sha256']
    }
    const [ak, short, reg] = cred.split('/')
    if (ak !== keyId || reg !== region) return false
    const cq = q.filter(([k]) => k !== 'X-Amz-Signature').map(([k, v]) => [enc3986(k), enc3986(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&')
    const names = signedHeaders.split(';')
    const ch = names.map((n) => `${n}:${String(req.headers[n] ?? '').trim().replace(/\s+/g, ' ')}\n`).join('')
    const canonical = [req.method, url.pathname, cq, ch, signedHeaders, payload].join('\n')
    const scope = `${short}/${region}/s3/aws4_request`
    const sts = ['AWS4-HMAC-SHA256', amz, scope, sha(canonical)].join('\n')
    const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, short), region), 's3'), 'aws4_request')
    return hmac(key, sts).toString('hex') === given
  }

  const xml = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/xml' }); res.end(`<?xml version="1.0" encoding="UTF-8"?>${body}`) }
  const err = (res, code, c) => xml(res, code, `<Error><Code>${c}</Code><Message>${c}</Message></Error>`)

  const server = http.createServer(async (req, res) => {
    stats.requests++
    const origin = req.headers.origin
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Access-Control-Expose-Headers', 'ETag, Content-Range, Content-Length, Accept-Ranges')
      res.setHeader('Vary', 'Origin')
    }
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE, HEAD')
      res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] ?? '*')
      res.setHeader('Access-Control-Max-Age', '600')
      res.writeHead(204); res.end(); return
    }
    const url = new URL(req.url, `http://${req.headers.host}`)
    const chunks = []; for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks)
    if (stats.delayMs) await new Promise((r) => setTimeout(r, stats.delayMs))
    if (!verify(req, url)) { stats.badSignatures++; return err(res, 403, 'SignatureDoesNotMatch') }
    const parts = url.pathname.split('/').slice(1)
    if (decodeURIComponent(parts[0]) !== bucket) return err(res, 404, 'NoSuchBucket')
    const key = parts.slice(1).map(decodeURIComponent).join('/')
    const sp = url.searchParams

    if (!key && req.method === 'GET') {
      const prefix = sp.get('prefix') ?? '', after = sp.get('start-after') ?? '', max = Number(sp.get('max-keys') ?? 1000)
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix) && k > after).sort()
      const page = keys.slice(0, max)
      return xml(res, 200, `<ListBucketResult><Name>${bucket}</Name><KeyCount>${page.length}</KeyCount><IsTruncated>${keys.length > max}</IsTruncated>${page.map((k) =>
        `<Contents><Key>${k}</Key><Size>${objects.get(k).body.length}</Size><ETag>"${sha(objects.get(k).body).slice(0, 32)}"</ETag><LastModified>${new Date().toISOString()}</LastModified></Contents>`).join('')}</ListBucketResult>`)
    }
    if (req.method === 'POST' && sp.has('uploads')) {
      const id = crypto.randomUUID(); uploads.set(id, { key, type: req.headers['content-type'], parts: new Map() })
      return xml(res, 200, `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`)
    }
    if (sp.has('uploadId')) {
      const u = uploads.get(sp.get('uploadId'))
      if (!u) return err(res, 404, 'NoSuchUpload')
      if (req.method === 'PUT') { u.parts.set(Number(sp.get('partNumber')), body); res.writeHead(200, { ETag: `"${sha(body).slice(0, 32)}"` }); res.end(); return }
      if (req.method === 'GET') return xml(res, 200, `<ListPartsResult><IsTruncated>false</IsTruncated>${[...u.parts.entries()].sort((a, b) => a[0] - b[0]).map(([n, b]) =>
        `<Part><PartNumber>${n}</PartNumber><ETag>"${sha(b).slice(0, 32)}"</ETag><Size>${b.length}</Size></Part>`).join('')}</ListPartsResult>`)
      if (req.method === 'POST') {
        const listed = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>([^<]+)<\/ETag>/g)]
        for (const [, n, etag] of listed) if (`"${sha(u.parts.get(Number(n)) ?? Buffer.alloc(0)).slice(0, 32)}"` !== etag) return err(res, 400, 'InvalidPart')
        objects.set(key, { body: Buffer.concat(listed.map(([, n]) => u.parts.get(Number(n)))), type: u.type })
        uploads.delete(sp.get('uploadId'))
        return xml(res, 200, `<CompleteMultipartUploadResult><Key>${key}</Key></CompleteMultipartUploadResult>`)
      }
      if (req.method === 'DELETE') { uploads.delete(sp.get('uploadId')); res.writeHead(204); res.end(); return }
    }
    if (req.method === 'PUT') { objects.set(key, { body, type: req.headers['content-type'] }); res.writeHead(200, { ETag: `"${sha(body).slice(0, 32)}"` }); res.end(); return }
    if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); res.end(); return }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const o = objects.get(key)
      if (!o) return err(res, 404, 'NoSuchKey')
      const headers = { 'Content-Type': sp.get('response-content-type') ?? o.type ?? 'application/octet-stream', 'Accept-Ranges': 'bytes' }
      if (sp.get('response-content-disposition')) headers['Content-Disposition'] = sp.get('response-content-disposition')
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
      if (m) {
        const size = o.body.length
        let start = m[1] ? Number(m[1]) : size - Number(m[2]), end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
        if (start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return }
        start = Math.max(0, start)
        res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 })
        res.end(req.method === 'HEAD' ? undefined : o.body.subarray(start, end + 1)); return
      }
      res.writeHead(200, { ...headers, 'Content-Length': o.body.length }); res.end(req.method === 'HEAD' ? undefined : o.body); return
    }
    err(res, 400, 'Unsupported')
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, objects, uploads, stats, port: server.address().port })))
}
