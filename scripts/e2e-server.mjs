#!/usr/bin/env node
// Runs the production build (API + worker) on loopback against a fresh disposable root.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.env.E2E_ROOT ?? '.e2e-data')
if (!process.env.KEEP_DATA) fs.rmSync(root, { recursive: true, force: true })
const port = process.env.PORT ?? '4417'
const env = { ...process.env, GALLERY_MODE: 'development', GALLERY_ROOT: root, PORT: port, APP_ORIGIN: `http://127.0.0.1:${port}`, MIN_FREE_BYTES: '0', CHUNK_BYTES: process.env.CHUNK_BYTES ?? String(1024 * 1024), WEB_ROOT: path.resolve('dist/web') }
const api = spawn('node', ['dist/server/server/main.js'], { env, stdio: 'inherit' })
const worker = spawn('node', ['dist/server/worker/main.js'], { env, stdio: 'inherit' })
const stop = () => { api.kill('SIGTERM'); worker.kill('SIGTERM'); setTimeout(() => process.exit(0), 300) }
process.on('SIGINT', stop); process.on('SIGTERM', stop)
api.on('exit', (c) => { if (c) { console.error('api exited', c); process.exit(c) } })
