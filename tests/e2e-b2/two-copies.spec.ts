import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type BrowserContext, type Page } from '@playwright/test'

/**
 * Two copies of the gallery on one device: on iOS a page opened inside another app can live on, playing,
 * after it was closed. Only the copy in front of the listener may make sound.
 */
const wav = (name: string) => ({ name, mimeType: 'audio/wav', buffer: fs.readFileSync(path.resolve('tests/fixtures/generated/long-60s-48k-stereo.wav')) })
const audio = (p: Page) => p.evaluate(() => { const a = (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio; return { paused: a.paused, t: a.currentTime, src: a.getAttribute('src') } })
const play = (p: Page, t: string) => p.locator('.list').getByRole('button', { name: `Play ${t}`, exact: true }).first().tap()
const playing = (p: Page) => expect.poll(async () => { const a = await audio(p); return !a.paused && a.t > 0.1 }).toBe(true)
const hide = (p: Page, hidden: boolean) => p.evaluate((h) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') })
  document.dispatchEvent(new Event('visibilitychange'))
}, hidden)

test.describe.configure({ mode: 'serial' })
let ctx: BrowserContext, old: Page
test.beforeAll(async ({ browser }) => {
  ctx = await browser.newContext({ viewport: { width: 393, height: 660 }, isMobile: true, hasTouch: true })
  old = await ctx.newPage()
  await old.goto('/')
  await expect(old.locator('.connect h2')).toBeVisible()
  if (await old.locator('.connect h2').textContent() === 'Sign in') {
    await old.getByLabel('Gallery password').fill('keep the second harmony')
    await old.getByRole('button', { name: 'Sign in' }).tap()
  } else {
    for (const [l, v] of [['S3 endpoint', 'http://127.0.0.1:4431'], ['Bucket name', 'test-audio-gallery'], ['keyID', 'KEYIDTEST0000001'], ['applicationKey', 'SECRETtestsecretTESTsecret0001']] as const) await old.getByLabel(l).fill(v)
    await old.getByRole('button', { name: 'Connect' }).tap()
    await old.getByRole('button', { name: 'Skip for now' }).tap()
  }
  await old.locator('input[type=file][multiple]').setInputFiles([wav('Ghost A.wav'), wav('Ghost B.wav')])
  for (const n of ['A', 'B']) await expect(old.getByRole('button', { name: `Play Ghost ${n}`, exact: true })).toBeVisible({ timeout: 60_000 })
})
test.afterAll(async () => { await ctx.close() })

test('reopening the gallery takes over from a copy still playing out of sight', async () => {
  await play(old, 'Ghost A')
  await playing(old)
  await old.evaluate(() => { (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio.currentTime = 20 })
  await expect.poll(async () => (await audio(old)).t).toBeGreaterThan(20)
  await hide(old, true)
  const p = await ctx.newPage()
  await p.goto('/')
  await expect.poll(async () => (await audio(old)).paused).toBe(true)
  expect((await audio(old)).src).toBeNull() // let go completely: nothing left for iOS to resume
  // The listener sees what was playing and can go on from there.
  const go = p.locator('.transport').getByRole('button', { name: 'Play Ghost A', exact: true })
  await expect(go).toBeVisible()
  expect((await audio(p)).paused).toBe(true) // no sound without a tap
  await go.tap()
  await expect.poll(async () => (await audio(p)).t).toBeGreaterThan(20)
  await p.close()
})

test('playing in one copy silences the other, in both directions', async () => {
  await hide(old, false)
  const p = await ctx.newPage()
  await p.goto('/')
  await play(p, 'Ghost A')
  await playing(p)
  await play(old, 'Ghost B')
  await playing(old)
  await expect.poll(async () => (await audio(p)).paused).toBe(true)
  await expect(p.locator('.transport').getByRole('button', { name: /^Play Ghost A/ })).toBeVisible() // and says so
  await p.locator('.transport .t-play').tap()
  await playing(p)
  await expect.poll(async () => (await audio(old)).paused).toBe(true)
  await p.close()
})

test('opening a second visible copy does not interrupt the first', async () => {
  await play(old, 'Ghost A')
  await playing(old)
  const p = await ctx.newPage()
  await p.goto('/')
  await expect(p.getByRole('button', { name: 'Play Ghost A', exact: true })).toBeVisible()
  await p.waitForTimeout(500)
  expect((await audio(old)).paused).toBe(false)
  await p.close()
})

test('a page that is being closed lets go of its audio, and recovers if it comes back', async () => {
  await old.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  expect(await audio(old)).toMatchObject({ paused: true, src: null })
  await expect(old.locator('.transport').getByRole('button', { name: 'Play Ghost A', exact: true })).toBeVisible()
  await old.locator('.transport .t-play').tap()
  await playing(old)
})

test('another app taking over the sound keeps it: a hidden gallery does not start again by itself', async () => {
  await hide(old, true)
  const el = (f: 'pause' | 'play') => old.evaluate((w) => { void (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio[w]() }, f)
  await old.evaluate(() => {
    const a = (window as unknown as { __agAudio: HTMLAudioElement; __pauses: number }).__agAudio
    const w = window as unknown as { __pauses: number }
    w.__pauses = 0
    a.pause = function () { w.__pauses++; HTMLMediaElement.prototype.pause.call(this) }
  })
  await el('pause') // iOS pauses the page when another app starts…
  // …and the page must answer with a pause of its own, which is what cancels WebKit's automatic resume.
  await expect.poll(() => old.evaluate(() => (window as unknown as { __pauses: number }).__pauses)).toBe(2)
  expect(await old.evaluate(() => (navigator as { audioSession?: { type: string } }).audioSession?.type ?? 'auto')).toBe('auto') // no lasting claim
  await expect.poll(async () => (await audio(old)).paused).toBe(true)
  await hide(old, false)
  await expect(old.locator('.transport').getByRole('button', { name: 'Play Ghost A', exact: true })).toBeVisible()
})

test('a paused file that the system drops stays silent, and plays again on request', async () => {
  await old.locator('.transport .t-play').tap()
  await playing(old)
  await old.locator('.transport .t-play').tap()
  await expect.poll(async () => (await audio(old)).paused).toBe(true)
  await old.evaluate(() => { (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio.dispatchEvent(new Event('error')) })
  await old.waitForTimeout(700)
  expect((await audio(old)).paused).toBe(true)
  await old.locator('.transport .t-play').tap()
  await playing(old)
})

test('a local copy that never starts is replaced by streaming', async () => {
  await old.evaluate(() => {
    const w = window as unknown as { __realPlay: typeof HTMLMediaElement.prototype.play }
    w.__realPlay = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () { return this.src.startsWith('blob:') ? new Promise<void>(() => {}) : w.__realPlay.call(this) }
  })
  await play(old, 'Ghost B')
  await playing(old)
  expect((await audio(old)).src).not.toMatch(/^blob:/)
  await old.evaluate(() => { HTMLMediaElement.prototype.play = (window as unknown as { __realPlay: typeof HTMLMediaElement.prototype.play }).__realPlay })
})

test('deleting the playing recording, and signing out, silence the player and clear it', async () => {
  await play(old, 'Ghost A')
  await playing(old)
  await old.getByRole('button', { name: 'More options for Ghost A' }).first().tap()
  await old.getByRole('button', { name: 'Delete…' }).tap()
  await old.getByRole('dialog', { name: 'Delete Ghost A' }).getByRole('button', { name: 'Delete' }).tap()
  await expect(old.locator('.transport')).toHaveCount(0)
  expect(await audio(old)).toMatchObject({ paused: true, src: null })
  await play(old, 'Ghost B')
  await playing(old)
  await old.locator('.filter-btn').tap()
  await old.getByRole('button', { name: /Devices/ }).tap()
  await old.getByRole('button', { name: 'Sign out…' }).tap()
  await old.getByRole('button', { name: 'Sign out of this device' }).tap()
  await expect(old.locator('.transport')).toHaveCount(0)
  expect(await audio(old)).toMatchObject({ paused: true, src: null })
})
