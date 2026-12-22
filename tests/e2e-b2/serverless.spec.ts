import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'

const FIX = path.resolve('tests/fixtures/generated')
const payload = (f: string, name: string) => ({ name, mimeType: 'audio/wav', buffer: fs.readFileSync(path.join(FIX, f)) })
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')
const audio = (p: Page) => p.evaluate(() => { const a = (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio; return { paused: a.paused, t: a.currentTime, src: a.currentSrc } })

test('serverless: connect, upload, sync to a second device, play, seek, comment, rename, download', async ({ browser }) => {
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const d = await desk.newPage()
  const errors: string[] = []
  d.on('pageerror', (e) => errors.push(String(e)))
  await d.goto('/')
  await expect(d.getByRole('heading', { name: 'Set up storage' })).toBeVisible()
  await expect(d.getByRole('button', { name: 'Add audio' })).toHaveCount(0)
  // A wrong key is explained, not silently accepted.
  await d.getByLabel('S3 endpoint').fill('http://127.0.0.1:4431')
  await d.getByLabel('Bucket name').fill('test-audio-gallery')
  await d.getByLabel('keyID').fill('KEYIDTEST0000001')
  await d.getByLabel('applicationKey').fill('WRONGtestsecretTESTsecret0001')
  await d.getByRole('button', { name: 'Connect' }).click()
  await expect(d.getByRole('alert')).toContainText('application key is not accepted')
  await d.getByLabel('applicationKey').fill('SECRETtestsecretTESTsecret0001')
  await d.getByRole('button', { name: 'Connect' }).click()
  // Choose the gallery password other devices will use.
  await expect(d.getByRole('heading', { name: 'Choose a password' })).toBeVisible()
  await d.getByLabel('Gallery password').fill('short')
  await d.getByLabel('Type it again').fill('short')
  await d.getByRole('button', { name: 'Save password' }).click()
  await expect(d.getByRole('alert')).toContainText('at least 8')
  await d.getByLabel('Gallery password').fill('keep the second harmony')
  await d.getByLabel('Type it again').fill('keep the second harmony')
  await d.getByRole('button', { name: 'Save password' }).click()
  await d.getByRole('button', { name: 'Open my gallery' }).click()
  await expect(d.getByRole('heading', { name: 'Drop your first WAV here' })).toBeVisible()
  const vault = await (await d.request.get('/vault.json')).text()
  expect(vault).not.toContain('SECRETtestsecret')
  expect(vault).not.toContain('test-audio-gallery')

  await d.locator('input[type=file][multiple]').setInputFiles([
    payload('long-60s-48k-stereo.wav', 'Bus demo (v3).wav'), payload('f32-over-unity-cue.wav', 'நிலா — Ærlig.wav'), payload('float-nan.wav', 'Broken.wav'), payload('bext-dated.wav', 'Dated take.wav'),
  ])
  const tray = d.getByRole('region', { name: 'Uploads' })
  await expect(tray.getByText(/Not added\. The file contains invalid/)).toBeVisible({ timeout: 30_000 })
  await expect(tray.getByText(/Safe to close this page/)).toBeVisible({ timeout: 60_000 })
  await d.getByRole('button', { name: 'Filters' }).click()
  await d.getByRole('button', { name: /Devices/ }).click()
  await expect(d.getByText(/sign in with your gallery password/)).toBeVisible()
  expect(await d.locator('img').count()).toBe(0) // no QR codes
  await desk.close() // the desktop goes away

  const phone = await browser.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true })
  const p = await phone.newPage()
  p.on('pageerror', (e) => errors.push(String(e)))
  await p.goto('/')
  await expect(p.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await p.getByLabel('Gallery password').fill('keep the second harmonY')
  await p.getByRole('button', { name: 'Sign in' }).tap()
  await expect(p.getByRole('alert')).toContainText('isn’t right')
  await p.getByLabel('Gallery password').fill('keep the second harmony')
  await p.getByRole('button', { name: 'Sign in' }).tap()
  await expect(p.getByText('Signed in. This device now shows your gallery.')).toBeVisible()
  await expect(p.getByRole('button', { name: 'Play Bus demo (v3)', exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(p.getByRole('button', { name: 'Play நிலா — Ærlig', exact: true })).toBeVisible()
  await expect(p.getByRole('button', { name: /Broken/ })).toHaveCount(0)
  // The list date comes from the file itself (embedded recording date), not the upload time.
  await expect(p.getByRole('listitem').filter({ hasText: 'Dated take' })).toContainText('3 Nov 2025 · 01:13')
  // Nothing may be wider than the phone, or mobile browsers zoom the whole page out.
  expect(await p.evaluate(() => [...document.querySelectorAll('body *')].every((el) => el.getBoundingClientRect().right <= innerWidth + 0.5))).toBe(true)

  await p.getByRole('button', { name: 'Play Bus demo (v3)', exact: true }).tap()
  await expect.poll(async () => (await audio(p)).t, { timeout: 15_000 }).toBeGreaterThan(0.2)
  const seek = p.getByRole('slider', { name: /Seek in/ })
  await seek.evaluate((el: HTMLInputElement) => { el.value = String(Number(el.max) * 0.8); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })) })
  await expect.poll(async () => (await audio(p)).t, { timeout: 15_000 }).toBeGreaterThan(47.5)
  expect((await audio(p)).src).toMatch(/X-Amz-Signature=|^blob:/)

  await p.getByRole('button', { name: 'More options for Bus demo (v3)' }).tap()
  await p.getByRole('button', { name: /^Comments/ }).tap()
  await p.getByRole('textbox', { name: 'New comment' }).fill('Keep this second harmony')
  await p.getByRole('button', { name: 'Send' }).tap()
  await expect(p.locator('.note:not(.pending) .note-body')).toHaveText(['Keep this second harmony'])
  await p.keyboard.press('Escape')

  await p.getByRole('button', { name: 'More options for Bus demo (v3)' }).tap()
  await p.getByRole('button', { name: 'Edit file' }).tap()
  await p.getByRole('dialog', { name: 'Edit Bus demo (v3)' }).getByRole('textbox', { name: 'Title' }).fill('Bus demo (final)')
  await p.getByRole('button', { name: 'Save changes' }).tap()
  await expect(p.getByRole('button', { name: 'Pause Bus demo (final)', exact: true }).first()).toBeVisible() // still playing, renamed in place

  await p.getByRole('button', { name: 'More options for Bus demo (final)' }).tap()
  const href = await p.getByRole('link', { name: /^Download/ }).getAttribute('href')
  const res = await p.request.get(href!)
  expect(res.headers()['content-disposition']).toContain('Bus%20demo%20(v3).wav')
  expect(sha(await res.body())).toBe(sha(fs.readFileSync(path.join(FIX, 'long-60s-48k-stereo.wav'))))
  await p.keyboard.press('Escape') // close the menu

  // A third, fresh session sees the rename and the comment (state lives only in the bucket).
  const third = await browser.newContext()
  const q = await third.newPage()
  await q.goto('/')
  await q.getByLabel('Gallery password').fill('keep the second harmony')
  await q.getByRole('button', { name: 'Sign in' }).click()
  await expect(q.getByRole('button', { name: 'Play Bus demo (final)', exact: true })).toBeVisible({ timeout: 30_000 })
  await q.getByRole('button', { name: 'More options for Bus demo (final)' }).click()
  await expect(q.getByRole('button', { name: /^Comments/ })).toContainText('1')
  await q.keyboard.press('Escape')

  // Delete from the phone: confirmation first, then the track and its audio are gone everywhere.
  const keysBefore = await (await q.request.get('/__s3keys')).json() as string[]
  await p.getByRole('button', { name: 'More options for நிலா — Ærlig' }).tap()
  await p.getByRole('button', { name: 'Delete…' }).tap()
  const confirm = p.getByRole('dialog', { name: 'Delete நிலா — Ærlig' })
  await expect(confirm).toContainText('can’t be undone')
  await confirm.getByRole('button', { name: 'Cancel' }).tap()
  await expect(p.getByRole('button', { name: 'Play நிலா — Ærlig', exact: true })).toBeVisible()
  await p.getByRole('button', { name: 'More options for நிலா — Ærlig' }).tap()
  await p.getByRole('button', { name: 'Delete…' }).tap()
  await p.getByRole('dialog', { name: 'Delete நிலா — Ærlig' }).getByRole('button', { name: 'Delete' }).tap()
  await expect(p.getByRole('button', { name: /நிலா/ })).toHaveCount(0)
  const keysAfter = await (await q.request.get('/__s3keys')).json() as string[]
  expect(keysBefore.filter((k) => k.startsWith('originals/')).length - keysAfter.filter((k) => k.startsWith('originals/')).length).toBe(1)
  await q.reload()
  await expect(q.getByRole('button', { name: 'Play Bus demo (final)', exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(q.getByRole('button', { name: /நிலா/ })).toHaveCount(0)
  const stats = await (await q.request.get('/__s3stats')).json() as { badSignatures: number }
  expect(stats.badSignatures).toBe(1) // only the deliberately wrong key
  expect(errors).toEqual([])
  await third.close(); await phone.close()
})
