import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'

/** The enlarged player on a phone: opens from the playback area, scrolls between files, tap pauses. */
const FIX = path.resolve('tests/fixtures/generated')
const PASSWORD = 'keep the second harmony'
const wav = (name: string) => ({ name, mimeType: 'audio/wav', buffer: fs.readFileSync(path.join(FIX, 'long-60s-48k-stereo.wav')) })
const audio = (p: Page) => p.evaluate(() => {
  const a = (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio
  return { paused: a.paused, t: a.currentTime, src: a.currentSrc.split('?')[0] }
})
const viewer = (p: Page) => p.getByRole('dialog', { name: 'Now playing' })
const inView = (p: Page) => p.locator('.np-scroll').evaluate((el) => {
  const mid = el.scrollTop + el.clientHeight / 2
  return [...el.querySelectorAll<HTMLElement>('.np-slide')].find((s) => s.offsetTop <= mid && s.offsetTop + s.offsetHeight > mid)?.querySelector('.np-title')?.textContent
})
/** A real finger drag. `share` is the part of the screen height travelled; negative swipes up (next file). */
async function drag(p: Page, share: number, stepMs = 16) {
  const cdp = await p.context().newCDPSession(p)
  const h = p.viewportSize()!.height, x = 196, y = share < 0 ? h * 0.72 : h * 0.15
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let i = 1; i <= 10; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + h * share * i / 10 }] })
    await p.waitForTimeout(stepMs)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

async function signIn(p: Page) {
  await p.goto('/')
  const heading = p.locator('.connect h2')
  await expect(heading).toBeVisible()
  if (await heading.textContent() === 'Set up storage') {
    await p.getByLabel('S3 endpoint').fill('http://127.0.0.1:4431')
    await p.getByLabel('Bucket name').fill('test-audio-gallery')
    await p.getByLabel('keyID').fill('KEYIDTEST0000001')
    await p.getByLabel('applicationKey').fill('SECRETtestsecretTESTsecret0001')
    await p.getByRole('button', { name: 'Connect' }).tap()
    await p.getByRole('button', { name: 'Skip for now' }).tap()
  } else {
    await p.getByLabel('Gallery password').fill(PASSWORD)
    await p.getByRole('button', { name: 'Sign in' }).tap()
  }
  await expect(p.getByText('Signed in. This device now shows your gallery.')).toBeVisible()
}

test.describe.configure({ mode: 'serial' })
let p: Page
test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 660 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
  p = await ctx.newPage()
  // These tests cover streaming; playing from the device is covered in speed.spec.ts.
  await p.route(/\/(originals|listen)\/.*X-Amz-Signature=/, (r) => (r.request().resourceType() === 'fetch' && r.request().method() === 'GET' ? r.abort() : r.fallback()))
  // Record what the page asks the lock screen and headset buttons to do.
  await p.addInitScript(() => {
    const w = window as unknown as { __actions: Record<string, boolean> }
    w.__actions = {}
    const orig = MediaSession.prototype.setActionHandler
    MediaSession.prototype.setActionHandler = function (a, h) { w.__actions[a] = !!h; return orig.call(this, a, h) }
  })
})
test.afterAll(async () => { await p.context().close() })

test('no text field on the connect screen is small enough to make iOS zoom the page', async () => {
  await p.goto('/')
  await expect(p.locator('.connect h2')).toBeVisible()
  if (await p.locator('.connect h2').textContent() === 'Sign in') await p.getByRole('button', { name: 'Set up storage instead' }).tap()
  const sizes = await p.locator('.connect input').evaluateAll((els) => els.map((e) => parseFloat(getComputedStyle(e).fontSize)))
  expect(sizes).toHaveLength(4)
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16)
})

test('glass highlights never float away from their controls while the page is zoomed', async () => {
  await signIn(p)
  const layer = p.locator('.optics-layer')
  await expect(layer).toBeVisible()
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.0667 })
  await expect(layer).toBeHidden()
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
  await expect(layer).toBeVisible()
})

test('pressing the playback area enlarges the player with the file logo in the middle', async () => {
  await p.locator('input[type=file][multiple]').setInputFiles([wav('Swipe A.wav'), wav('Swipe B.wav'), wav('Swipe C.wav')])
  for (const n of ['A', 'B', 'C']) await expect(p.getByRole('button', { name: `Play Swipe ${n}`, exact: true })).toBeVisible({ timeout: 60_000 })
  await p.locator('.search input').fill('Swipe')
  await p.locator('.select select').selectOption('title-asc')
  await p.getByRole('button', { name: 'Play Swipe A', exact: true }).tap()
  await expect.poll(async () => (await audio(p)).t, { timeout: 15_000 }).toBeGreaterThan(0.1)

  // The seek bar and buttons keep their own jobs.
  await p.locator('.transport .seek').tap()
  await p.locator('.transport .t-play').tap()
  await expect(viewer(p)).toHaveCount(0)
  await p.locator('.transport .t-play').tap()

  await p.locator('.transport-text').tap()
  await expect(viewer(p)).toBeVisible()
  const glyph = (await viewer(p).locator('.np-slide.is-active .np-glyph').boundingBox())!
  await p.waitForTimeout(400) // opening animation
  const g = (await viewer(p).locator('.np-slide.is-active .np-glyph').boundingBox())!
  expect(glyph.width).toBeGreaterThan(80)
  expect(Math.abs(g.x + g.width / 2 - 393 / 2)).toBeLessThan(2)
  expect(Math.abs(g.y + g.height / 2 - 660 / 2)).toBeLessThan(2)
  expect((await audio(p)).paused).toBe(false)
  expect(await inView(p)).toBe('Swipe A')
  await expect(viewer(p).locator('.np-slide')).toHaveCount(3) // files without a listening copy are queued too
})

test('scrolling plays the next and the previous file, one at a time', async () => {
  const first = (await audio(p)).src
  // A small nudge springs back and must not interrupt the file.
  await drag(p, -0.1)
  await p.waitForTimeout(700)
  expect(await audio(p)).toMatchObject({ src: first, paused: false })
  await drag(p, -0.6)
  await expect.poll(async () => (await audio(p)).src).not.toBe(first)
  await expect(viewer(p).locator('.np-slide.is-active .np-title')).toHaveText('Swipe B')
  await expect.poll(async () => { const a = await audio(p); return !a.paused && a.t > 0.1 }).toBe(true)
  await drag(p, 0.6)
  await expect.poll(async () => (await audio(p)).src).toBe(first)
  await expect.poll(async () => (await audio(p)).paused).toBe(false)
})

test('one swipe moves one file, even when the browser overshoots', async () => {
  await expect(viewer(p).locator('.np-slide.is-active .np-title')).toHaveText('Swipe A')
  await p.locator('.np-scroll').evaluate((el) => {
    el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }))
    el.scrollTo({ top: el.clientHeight * 2, behavior: 'instant' })
    el.dispatchEvent(new TouchEvent('touchend', { bubbles: true }))
  })
  await expect.poll(() => inView(p)).toBe('Swipe B')
  await expect(viewer(p).locator('.np-slide.is-active .np-title')).toHaveText('Swipe B')
  await p.waitForTimeout(500)
  await drag(p, 0.6)
  await expect(viewer(p).locator('.np-slide.is-active .np-title')).toHaveText('Swipe A')
  await expect.poll(async () => (await audio(p)).paused).toBe(false)
})

test('a tap in the middle pauses with an opaque pause sign; scrolling on plays again', async () => {
  await p.touchscreen.tap(393 / 2, 330)
  await expect.poll(async () => (await audio(p)).paused).toBe(true)
  const sign = viewer(p).locator('.np-slide.is-active .np-sign')
  await expect(sign).toBeVisible()
  await p.waitForTimeout(300)
  const s = await sign.evaluate((el) => { const c = getComputedStyle(el), r = el.getBoundingClientRect(); return { o: c.opacity, bg: c.backgroundColor, x: r.x + r.width / 2, y: r.y + r.height / 2 } })
  expect(s.o).toBe('1')
  expect(s.bg).toMatch(/^rgb\(/) // no alpha channel
  expect(Math.abs(s.x - 393 / 2)).toBeLessThan(2)
  expect(Math.abs(s.y - 330)).toBeLessThan(2)
  await p.touchscreen.tap(393 / 2, 330)
  await expect.poll(async () => (await audio(p)).paused).toBe(false)
  await expect(sign).toHaveCount(0)

  await p.touchscreen.tap(393 / 2, 330)
  await expect.poll(async () => (await audio(p)).paused).toBe(true)
  await drag(p, -0.6)
  await expect.poll(async () => (await audio(p)).paused).toBe(false)
  await expect(viewer(p).locator('.np-slide.is-active .np-title')).toHaveText('Swipe B')
})

test('the view follows when a file ends, survives a resize, and closes without stopping playback', async () => {
  await p.evaluate(() => { const a = (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio; a.currentTime = a.duration - 0.3 })
  await expect.poll(() => inView(p), { timeout: 10_000 }).toBe('Swipe C')
  await expect.poll(async () => (await audio(p)).paused).toBe(false)
  const src = (await audio(p)).src
  await p.setViewportSize({ width: 393, height: 780 })
  await p.waitForTimeout(600)
  expect(await inView(p)).toBe('Swipe C')
  expect((await audio(p)).src).toBe(src)
  await viewer(p).getByRole('button', { name: 'Close player' }).tap()
  await expect(viewer(p)).toHaveCount(0)
  expect((await audio(p)).paused).toBe(false)
  await expect(p.getByRole('button', { name: 'Pause Swipe C', exact: true }).first()).toBeVisible()
})

const system = (what: 'play' | 'pause') => p.evaluate((w) => (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio[w](), what)

test('lock screen and headset play/pause are left to the browser, so they work while the page is asleep', async () => {
  // A page handler would swallow the button press whenever iOS has suspended the page.
  const actions = await p.evaluate(() => (window as unknown as { __actions: Record<string, boolean> }).__actions)
  expect(actions.play ?? false).toBe(false)
  expect(actions.pause ?? false).toBe(false)
  expect(actions.previoustrack).toBe(true)
  // Skip buttons would replace next/previous on the iPhone lock screen.
  expect(actions.seekforward ?? false).toBe(false)
  expect(await p.evaluate(async () => {
    const src = navigator.mediaSession.metadata?.artwork[0]?.src
    return src ? (await fetch(src)).headers.get('content-type') : null
  })).toBe('image/png')
})

test('the screen follows play and pause that come from the system', async () => {
  const row = (verb: string) => p.locator('.transport').getByRole('button', { name: `${verb} Swipe C`, exact: true })
  await expect(row('Pause')).toBeVisible()
  await system('pause')
  await expect(row('Play')).toBeVisible()
  await system('play')
  await expect(row('Pause')).toBeVisible()
})

test('after hours of pause the phone buttons still count and playback resumes in place', async () => {
  const row = (verb: string) => p.locator('.transport').getByRole('button', { name: `${verb} Swipe C`, exact: true })
  const el = <T,>(fn: (a: HTMLAudioElement) => T) => p.evaluate(`(${fn.toString()})(window.__agAudio)`) as Promise<T>
  await el((a) => { a.currentTime = 20 })
  await expect.poll(async () => (await audio(p)).t).toBeGreaterThan(20.1)
  await p.evaluate(() => { const real = Date.now; Date.now = () => real() + 5.5 * 3600_000 })
  await system('pause')
  await expect(row('Play')).toBeVisible()
  const old = await el((a) => a.currentSrc)
  await row('Play').tap()
  await expect.poll(async () => (await audio(p)).t).toBeGreaterThan(20.1)
  expect(await el((a) => a.currentSrc)).not.toBe(old) // the ageing signed link was replaced
  expect((await audio(p)).t).toBeLessThan(26)
  await expect(row('Pause')).toBeVisible()
})

test('a connection that died during the pause is reopened by itself', async () => {
  const at = (await audio(p)).t
  await p.evaluate(() => { const a = (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio; a.dispatchEvent(new Event('error')) })
  await expect.poll(async () => { const a = await audio(p); return !a.paused && a.t >= at }).toBe(true)
  await expect(p.locator('.transport').getByRole('button', { name: 'Pause Swipe C', exact: true })).toBeVisible()
})
