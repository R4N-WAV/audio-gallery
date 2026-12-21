import { spawn } from 'node:child_process'
import type { Readable } from 'node:stream'

export interface SandboxOptions {
  cwd: string
  sandbox: 'unshare' | 'none'
  deadlineMs: number
  /** Address-space cap for the child (bytes). */
  memoryBytes?: number
  /** Largest file the child may write (bytes). */
  fileSizeBytes?: number
  signal?: AbortSignal
  onStdout?: (s: Readable) => Promise<void>
}

export interface SandboxResult { code: number | null; signal: NodeJS.Signals | null; stderr: string; timedOut: boolean; aborted: boolean }

export class DeadlineError extends Error { constructor() { super('processing deadline exceeded') } }

const STDERR_CAP = 8 * 1024

/**
 * Launch a decoder with an argument array (no shell), no stdin, a scrubbed environment,
 * rlimits via prlimit, optionally no network (user+net namespace), and its own process group
 * so the whole group is killed on deadline or lease loss.
 */
export function runSandboxed(bin: string, args: string[], o: SandboxOptions): Promise<SandboxResult> {
  const cpuSeconds = Math.max(1, Math.ceil(o.deadlineMs / 1000))
  const limits = [
    `--cpu=${cpuSeconds}`, `--as=${o.memoryBytes ?? 2 * 1024 ** 3}`, `--fsize=${o.fileSizeBytes ?? 2 * 1024 ** 3}`,
    '--nofile=64', '--core=0',
  ]
  const argv = ['prlimit', ...limits, '--', bin, ...args]
  const full = o.sandbox === 'unshare' ? ['unshare', '--user', '--map-root-user', '--net', '--', ...argv] : argv
  return new Promise((resolve, reject) => {
    const child = spawn(full[0]!, full.slice(1), {
      cwd: o.cwd, shell: false, detached: true, stdio: ['ignore', o.onStdout ? 'pipe' : 'ignore', 'pipe'],
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' },
    })
    let stderr = ''
    let timedOut = false, aborted = false
    const killGroup = () => { try { if (child.pid) process.kill(-child.pid, 'SIGKILL') } catch { /* already gone */ } }
    const timer = setTimeout(() => { timedOut = true; killGroup() }, o.deadlineMs)
    const onAbort = () => { aborted = true; killGroup() }
    o.signal?.addEventListener('abort', onAbort, { once: true })
    child.stderr!.on('data', (d: Buffer) => { if (stderr.length < STDERR_CAP) stderr += d.toString('utf8').slice(0, STDERR_CAP - stderr.length) })
    const consumer = o.onStdout && child.stdout ? o.onStdout(child.stdout).catch((e: unknown) => { killGroup(); throw e }) : Promise.resolve()
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      o.signal?.removeEventListener('abort', onAbort)
      consumer.then(
        () => resolve({ code, signal, stderr: sanitize(stderr), timedOut, aborted }),
        (e: unknown) => reject(e),
      )
    })
  })
}

/** Keep stderr useful but free of local paths. */
export function sanitize(s: string): string {
  return s.replace(/\/[^\s'"]+/g, '<path>').slice(0, 2000)
}
