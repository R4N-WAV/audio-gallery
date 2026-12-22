import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'

/** Playback should not wait for storage: with 400 ms added to every storage answer, taps still start at once. */
const wav = (name: string) => ({ name, mimeType: 'audio/wav', buffer: fs.readFileSync(path.resolve('tests/fixtures/generated/long-60s-48k-stereo.wav')) })
const DELAY = 400
const tapToPlaying = (p: Page, title: string) => p.evaluate((t) => new Promise<number>((done) => {
  const a = (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio
  const at = performance.now()
  a.addEventListener('playing', () => done(performance.now() - at), { once: true })
  document.querySelector<HTMLElement>(`.list [aria-label="Play ${t}"]`)!.click()
}), title)
const src = (p: Page) => p.evaluate(() => (window as unknown as { __agAudio: HTMLAudioElement }).__agAudio.currentSrc)
const onDevice = (p: Page) => p.evaluate(async () => (await caches.has('ag.audio.v1')) ? (await (await caches.open('ag.audio.v1')).keys()).length : 0)
const box = async (p: Page, sel: string) => (await p.locator(sel).first().boundingBox())!

test.describe.configure({ mode: 'serial' })
let p: Page
test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 660 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
  p = await ctx.newPage()
  await p.goto('/')
  await p.getByLabel('Gallery password').fill('keep the second harmony')
  await p.getByRole('button', { name: 'Sign in' }).tap()
  await expect(p.getByText('Signed in. This device now shows your gallery.')).toBeVisible()
})
test.afterAll(async () => { await p.request.get('/__s3delay?0'); await p.context().close() })

test('a browser without its own AAC encoder still makes the small listening copy', async () => {
  const count = async () => ((await (await p.request.get('/__s3keys')).json()) as string[]).filter((k) => /^listen\/.*\.m4a$/.test(k)).length
  const before = await count()
  await p.locator('input[type=file][multiple]').setInputFiles([wav('Fast A.wav'), wav('Fast B.wav'), wav('Fast long title that needs two whole lines on a phone.wav')])
  await expect.poll(count, { timeout: 60_000 }).toBe(before + 3)
})

test('files near the top and next in line are fetched ahead, so a tap plays from the device', async () => {
  await p.request.get(`/__s3delay?${DELAY}`)
  await p.locator('.search input').fill('Fast')
  await expect.poll(() => onDevice(p), { timeout: 30_000 }).toBeGreaterThanOrEqual(3)
  await p.waitForTimeout(300)
  expect(await tapToPlaying(p, 'Fast A')).toBeLessThan(DELAY / 2)
  expect(await src(p)).toMatch(/^blob:/)
  expect(await tapToPlaying(p, 'Fast B')).toBeLessThan(DELAY / 2)
})

test('reopening shows the list and plays without waiting for storage', async () => {
  await p.request.get('/__s3delay?3000')
  await p.reload()
  await expect(p.getByRole('button', { name: 'Play Fast A', exact: true })).toBeVisible({ timeout: 1500 })
  await p.waitForTimeout(500)
  expect(await tapToPlaying(p, 'Fast A')).toBeLessThan(DELAY / 2)
  await p.request.get('/__s3delay?0')
})

test('the player lines up with the list and its own controls', async () => {
  const list = await box(p, '.search'), dock = await box(p, '.transport')
  expect(Math.abs(dock.x - list.x)).toBeLessThan(1)
  expect(Math.abs(dock.width - list.width)).toBeLessThan(1)
  const title = await box(p, '.transport-title'), play = await box(p, '.t-play')
  expect(Math.abs(title.y + title.height / 2 - (play.y + play.height / 2))).toBeLessThan(2)
  const sort = await box(p, '.toolbar-row > :nth-child(1)'), filter = await box(p, '.toolbar-row > :nth-child(2)')
  expect(Math.abs(sort.width - filter.width)).toBeLessThan(1)
  // The waveform and the page around it share one centre.
  const off = await p.locator('.glyph').first().evaluate((svg) => {
    const [page, , wave] = [...svg.querySelectorAll('path')].map((x) => x.getBBox())
    const vb = (svg as unknown as SVGSVGElement).viewBox.baseVal
    return [page!.x + page!.width / 2 - vb.width / 2, wave!.x + wave!.width / 2 - vb.width / 2]
  })
  for (const o of off) expect(Math.abs(o)).toBeLessThan(0.1)
})

for (const [w, h] of [[393, 660], [320, 568], [430, 932], [1440, 900]] as const) {
  test(`a long title never touches the logo or the seek bar in the enlarged player at ${w}×${h}`, async () => {
    await p.setViewportSize({ width: w, height: h })
    await p.locator('.search input').fill('Fast long')
    const row = p.getByRole('button', { name: 'Play Fast long title that needs two whole lines on a phone', exact: true }).first()
    await row.tap()
    await expect(p.locator('.transport-title')).toHaveText(/^Fast long/)
    await p.locator('.transport-title').tap()
    await p.waitForTimeout(400)
    const a = '.np-slide.is-active '
    const logo = await box(p, `${a}.np-glyph`), text = await box(p, `${a}.np-text`), seek = await box(p, '.np-foot .seek')
    expect(text.y).toBeGreaterThanOrEqual(logo.y + logo.height + 4)
    expect(text.y + text.height).toBeLessThanOrEqual(seek.y + 4)
    expect(Math.abs(logo.y + logo.height / 2 - h / 2)).toBeLessThan(2)
    expect(await p.locator('.np-hit').evaluateAll((els) => els.some((e) => e.matches(':focus-visible')))).toBe(false) // no frame around the screen
    await p.keyboard.press('Space')
    await expect(p.locator('.np-sign')).toBeVisible()
    await p.keyboard.press('Escape')
  })
}

test('signing out removes the audio kept on the device', async () => {
  expect(await onDevice(p)).toBeGreaterThan(0)
  await p.locator('.filter-btn').tap()
  await p.getByRole('button', { name: /Devices/ }).tap()
  await p.getByRole('button', { name: 'Sign out…' }).tap()
  await p.getByRole('button', { name: 'Sign out of this device' }).tap()
  await expect.poll(() => onDevice(p)).toBe(0)
})
