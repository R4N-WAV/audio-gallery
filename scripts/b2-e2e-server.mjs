#!/usr/bin/env node
// Test harness for the serverless build: a fake B2 (S3 API) plus a static server for dist/pages-test.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { startFakeS3 } from '../tests/fake-s3.mjs'

const root = path.resolve('dist/pages-test')
fs.rmSync(path.join(root, 'vault.json'), { force: true })
const s3 = await startFakeS3({ port: 4431, bucket: 'test-audio-gallery', keyId: 'KEYIDTEST0000001', secret: 'SECRETtestsecretTESTsecret0001' })
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' }
http.createServer((req, res) => {
  if (req.url.startsWith('/__s3delay?')) { s3.stats.delayMs = Number(req.url.split('?')[1]) || 0; res.end('ok'); return }
  if (req.url === '/__s3stats') { res.end(JSON.stringify(s3.stats)); return }
  if (req.url === '/__s3keys') { res.end(JSON.stringify([...s3.objects.keys()])); return }
  if (req.url === '/__vault' && req.method === 'PUT') { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => { fs.writeFileSync(path.join(root, 'vault.json'), Buffer.concat(c)); res.end('ok') }); return }
  let p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (p.endsWith('vault.json') && !fs.existsSync(p)) { res.writeHead(404); res.end(); return }
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(root, 'index.html')
  res.writeHead(200, { 'content-type': types[path.extname(p)] ?? 'application/octet-stream' })
  fs.createReadStream(p).pipe(res)
}).listen(4432, '127.0.0.1', () => console.log('static on 4432, fake s3 on 4431'))
