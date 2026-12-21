import fs from 'node:fs'
import { test, expect, devices } from '@playwright/test'
import { audioState, copyAs, sha, uploadFiles, waitReady } from './util'

/**
 * The acceptance path: drop three WAVs in the studio, close the desktop after receipt, then on a
 * separate phone-sized session with no local state: discover, play, seek to 80 %, comment, download
 * and compare bytes.
 */
test('studio to phone, next morning', async ({ browser }) => {
  const files = [copyAs('pcm24-48k-stereo.wav', 'Late night hook.wav'), copyAs('long-60s-48k-stereo.wav', 'Bus demo (v3).wav'),
    copyAs('f32-over-unity-cue.wav', 'நிலா — Ærlig.wav')]

  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const studio = await desk.newPage()
  await studio.goto('/')
  await expect(studio.getByRole('heading', { name: 'Drop your first WAV here' })).toBeVisible()
  await uploadFiles(studio, files)
  const tray = studio.getByRole('region', { name: 'Uploads' })
  await expect(tray.getByRole('button', { name: /^3 of 3 saved/ })).toBeVisible({ timeout: 60_000 })
  await expect(tray.getByText(/Safe to close this page/)).toBeVisible()
  await expect(studio.getByRole('status').filter({ hasText: '3 of 3 saved on the server.' })).toHaveCount(1)
  await desk.close() // walk away once the originals are received

  const phone = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 393, height: 852 } })
  const p = await phone.newPage()
  await p.goto('/')
  for (const t of ['Late night hook', 'Bus demo (v3)', 'நிலா — Ærlig']) await waitReady(p, t)
  expect(await audioState(p)).toMatchObject({ paused: true }) // no autoplay

  await p.getByRole('button', { name: 'Play Bus demo (v3)', exact: true }).tap()
  await expect.poll(async () => (await audioState(p))?.t ?? 0, { timeout: 15_000 }).toBeGreaterThan(0.2)
  const player = p.getByRole('region', { name: 'Player' })
  await expect(player.getByRole('button', { name: 'Pause Bus demo (v3)' })).toBeVisible()
  // Seek to 80 % via the real slider (keyboard End then arrow back is imprecise; set and commit).
  const seek = player.getByRole('slider', { name: /Seek in/ })
  await seek.evaluate((el: HTMLInputElement) => { el.value = String(Number(el.max) * 0.8); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })) })
  await expect.poll(async () => (await audioState(p))?.t ?? 0, { timeout: 10_000 }).toBeGreaterThan(47.5)
  const st = await audioState(p)
  expect(st!.paused).toBe(false)
  expect(st!.src).toMatch(/\/api\/revisions\/[0-9a-f-]{36}\/listen$/)

  // Three-dot menu: exactly Comments, Download, Edit file, in order. Opening it does not change playback.
  await p.getByRole('button', { name: 'More options for Bus demo (v3)' }).tap()
  const menu = p.getByRole('dialog', { name: 'Options for Bus demo (v3)' })
  await expect(menu.locator('.menu-item')).toHaveText([/^Comments/, /^Download/, /^Edit file/])
  await menu.getByRole('button', { name: /^Comments/ }).tap()
  const thread = p.getByRole('dialog', { name: 'Comments on Bus demo (v3)' })
  const box = thread.getByRole('textbox', { name: 'New comment' })
  await box.fill('Keep this second harmony')
  await box.press('Enter') // newline only
  await expect(box).toHaveValue('Keep this second harmony\n')
  await box.press('Control+Enter')
  await expect(thread.locator('.note:not(.pending) .note-body')).toHaveText(['Keep this second harmony\n'])
  expect((await audioState(p))!.paused).toBe(false) // playback alive through the thread
  await p.keyboard.press('Escape')
  await expect(p.getByRole('button', { name: 'More options for Bus demo (v3)' })).toBeFocused()

  // Download the untouched WAV and compare bytes.
  await p.getByRole('button', { name: 'More options for Bus demo (v3)' }).tap()
  const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('link', { name: /^Download/ }).tap()])
  expect(dl.suggestedFilename()).toBe('Bus demo (v3).wav')
  const saved = await dl.path()
  expect(sha(saved!)).toBe(sha(files[1]!))
  expect(fs.statSync(saved!).size).toBe(fs.statSync(files[1]!).size)

  // The comment is server state: a brand-new session sees it.
  const other = await browser.newContext()
  const q = await other.newPage()
  await q.goto('/')
  await q.getByRole('button', { name: 'More options for Bus demo (v3)' }).click()
  await q.getByRole('button', { name: /^Comments/ }).click()
  await expect(q.locator('.note-body')).toHaveText(['Keep this second harmony\n'])
  await other.close(); await phone.close()
})
