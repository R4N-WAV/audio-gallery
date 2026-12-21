#!/usr/bin/env node
// Development: API + worker + Vite, all on loopback, against a disposable data root.
import { spawn } from 'node:child_process'
import path from 'node:path'

const root = process.env.GALLERY_ROOT ?? path.resolve('.data/dev')
const env = { ...process.env, GALLERY_MODE: 'development', GALLERY_ROOT: root, APP_ORIGIN: 'http://127.0.0.1:5173', MIN_FREE_BYTES: process.env.MIN_FREE_BYTES ?? '1073741824' }
const procs = [
  ['api', 'npx', ['tsx', 'watch', 'src/server/main.ts']],
  ['worker', 'npx', ['tsx', 'watch', 'src/worker/main.ts']],
  ['web', 'npx', ['vite']],
].map(([name, cmd, args]) => {
  const p = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const tag = (d) => process.stdout.write(String(d).split('\n').filter(Boolean).map((l) => `[${name}] ${l}\n`).join(''))
  p.stdout.on('data', tag); p.stderr.on('data', tag)
  return p
})
console.log(`Development data root: ${root}\nOpen http://127.0.0.1:5173 (loopback only).`)
const stop = () => { procs.forEach((p) => p.kill('SIGTERM')); process.exit(0) }
process.on('SIGINT', stop); process.on('SIGTERM', stop)
