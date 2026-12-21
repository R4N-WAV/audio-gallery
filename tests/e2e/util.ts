import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, type Page } from '@playwright/test'

export const FIX = path.resolve('tests/fixtures/generated')
export const fx = (n: string) => path.join(FIX, n)
export const sha = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')

/**
 * Files are passed as in-memory payloads with their real names: headless Chromium in this
 * environment drops files whose filesystem path contains non-ASCII characters.
 */
export function payload(p: string, name = path.basename(p)) {
  return { name, mimeType: 'audio/wav', buffer: fs.readFileSync(p) }
}
export async function uploadFiles(page: Page, files: string[], selector = 'input[type=file][multiple]') {
  await page.locator(selector).setInputFiles(files.map((f) => payload(f)))
}
export async function waitReady(page: Page, title: string) {
  await expect(page.getByRole('button', { name: `Play ${title}`, exact: true })).toBeVisible({ timeout: 60_000 })
}
export async function audioState(page: Page) {
  return page.evaluate(() => {
    const a = (window as unknown as { __agAudio?: HTMLAudioElement }).__agAudio
    return a ? { paused: a.paused, t: a.currentTime, d: a.duration, src: a.currentSrc } : null
  })
}
/** Unique copy of a fixture so tests don't collide on titles. */
export function copyAs(src: string, name: string): string {
  const dir = path.join(FIX, 'e2e-copies')
  fs.mkdirSync(dir, { recursive: true })
  const p = path.join(dir, name)
  fs.copyFileSync(fx(src), p)
  return p
}
