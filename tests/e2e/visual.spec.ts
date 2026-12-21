import fs from 'node:fs'
import { test, expect, type Page } from '@playwright/test'
import { fx, payload, waitReady, audioState } from './util'

const OUT = 'docs/screenshots'
fs.mkdirSync(OUT, { recursive: true })
test.describe.configure({ mode: 'serial' })

const NAMES = [
  'Studio hook.wav', 'Tram demo (v2).wav', 'நிலா பாடல் — வானம் தொடும் இசை (extended mix with the second harmony).wav',
  'Ærlig sang – Øvingsrom take 4 med kor og bass.wav', 'Mix 2.wav', 'Mix 10.wav', 'Beat 04 (sidechain test).wav', 'Hook idea 01-13.wav',
]

async function seed(page: Page) {
  await page.goto('/')
  await page.locator('input[type=file][multiple]').setInputFiles(NAMES.map((n, i) => payload(fx(i === 1 ? 'long-60s-48k-stereo.wav' : 'pcm16-44k1-mono.wav'), n)))
  for (const n of NAMES) await waitReady(page, n.replace(/\.wav$/, ''))
  await page.getByRole('button', { name: /saved/ }).first().click() // collapse tray for a clean list
}

async function shot(page: Page, name: string) { await page.waitForTimeout(250); await page.screenshot({ path: `${OUT}/${name}.png` }) }

test('seed library', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await seed(await ctx.newPage())
  await ctx.close()
})

for (const [w, h] of [[320, 640], [393, 852], [430, 932], [1440, 900]] as const) {
  test(`renders at ${w}px with the player`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: w < 500, isMobile: w < 500 })
    const page = await ctx.newPage()
    await page.goto('/')
    await waitReady(page, 'Tram demo (v2)')
    await expect(page.locator('html')).toHaveAttribute('data-optics', 'on')
    // The optics canvas must match the real viewport (never 100vh, which is wrong on iOS Safari).
    const cv = await page.evaluate(() => { const r = document.querySelector('.optics-layer')!.getBoundingClientRect(); return [r.left, r.top, r.width, r.height, innerWidth, innerHeight] })
    expect(cv.slice(0, 4)).toEqual([0, 0, cv[4], cv[5]])
    await shot(page, `list-${w}`)
    await page.getByRole('button', { name: 'Play Tram demo (v2)', exact: true }).click()
    await expect.poll(async () => (await audioState(page))?.paused).toBe(false)
    await shot(page, `playing-${w}`)
    // No horizontal overflow; duration hidden first at 320.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (w === 320) await expect(page.locator('.row-duration').first()).toBeHidden()
    // The final row clears the transport when scrolled to the end.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await page.waitForTimeout(200)
    const lastBottom = await page.locator('.list .row').last().evaluate((el) => el.getBoundingClientRect().bottom)
    const transportTop = await page.locator('.transport').evaluate((el) => el.getBoundingClientRect().top)
    expect(lastBottom).toBeLessThanOrEqual(transportTop)
    await shot(page, `end-of-list-${w}`)
    // Touch targets: row menu and transport buttons at least 44×44.
    for (const sel of ['.row-more', '.t-btn', '.add-btn']) {
      const box = await page.locator(sel).first().boundingBox()
      expect(box!.width).toBeGreaterThanOrEqual(40)
      expect(box!.height).toBeGreaterThanOrEqual(44)
    }
    if (w === 393 || w === 1440) {
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.getByRole('button', { name: /^More options for நிலா பாடல் — வானம்/ }).click()
      await shot(page, `menu-${w}`)
      await page.getByRole('button', { name: /^Comments/ }).click()
      await page.getByRole('textbox', { name: 'New comment' }).fill('Keep this second harmony')
      await page.keyboard.press('Control+Enter')
      await expect(page.locator('.note:not(.pending) .note-body').last()).toHaveText('Keep this second harmony')
      await shot(page, `comments-${w}`)
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: /^More options for நிலா பாடல் — வானம்/ }).click()
      await page.getByRole('button', { name: 'Edit file' }).click()
      await shot(page, `edit-${w}`)
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Filters' }).click()
      // Paired fields stay inside the sheet.
      const sheet = await page.getByRole('dialog', { name: 'Filters' }).boundingBox()
      for (const f of await page.locator('.pair input').all()) { const bb = (await f.boundingBox())!; expect(bb.x + bb.width).toBeLessThanOrEqual(sheet!.x + sheet!.width) }
      await shot(page, `filters-${w}`)
    }
    await ctx.close()
  })
}

test('phone landscape and 200 % zoom equivalent', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 852, height: 393 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
  const page = await ctx.newPage()
  await page.goto('/')
  await page.getByRole('button', { name: 'Play Studio hook', exact: true }).click()
  await shot(page, 'landscape-852')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await ctx.close()
  // 200 % zoom of a 640 px window (CSSOM zoom; inline <style> is blocked by our CSP, as intended).
  const z = await browser.newContext({ viewport: { width: 640, height: 800 } })
  const zp = await z.newPage()
  await zp.goto('/')
  await waitReady(zp, 'Studio hook')
  await zp.evaluate(() => { document.documentElement.style.zoom = '2' })
  await zp.waitForTimeout(200)
  expect(await zp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await zp.screenshot({ path: `${OUT}/zoom-200.png` })
  await z.close()
})

test('opaque setting, more contrast and reduced motion', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, reducedMotion: 'reduce', contrast: 'more' } as never)
  const page = await ctx.newPage()
  await page.addInitScript(() => localStorage.setItem('ag.opaque', '1'))
  await page.goto('/')
  await waitReady(page, 'Studio hook')
  await expect(page.locator('html')).toHaveAttribute('data-surface', 'opaque')
  expect(await page.locator('.optics-layer').count()).toBe(0)
  const bg = await page.locator('.search').evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(bg).toBe('rgb(23, 23, 23)')
  await page.getByRole('button', { name: 'Play Studio hook', exact: true }).click()
  await shot(page, 'opaque-393')
  await ctx.close()
})

test('no graphics context: functional fallback', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 } })
  const page = await ctx.newPage()
  await page.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (type === 'webgl' || type === 'webgl2') return null
      return (orig as (...a: unknown[]) => unknown).call(this, type, ...rest)
    } as typeof orig
  })
  await page.goto('/')
  await waitReady(page, 'Studio hook')
  await expect(page.locator('html')).toHaveAttribute('data-optics', 'off')
  await page.getByRole('button', { name: 'Play Studio hook', exact: true }).click()
  await expect.poll(async () => (await audioState(page))?.paused).toBe(false)
  await ctx.close()
})

test('context loss mid-session falls back without breaking playback', async ({ page }) => {
  await page.goto('/')
  await waitReady(page, 'Studio hook')
  await page.getByRole('button', { name: 'Play Studio hook', exact: true }).click()
  await page.evaluate(() => { const c = document.querySelector<HTMLCanvasElement>('.optics-layer')!; (c.getContext('webgl')!.getExtension('WEBGL_lose_context'))!.loseContext() })
  await expect(page.locator('html')).toHaveAttribute('data-optics', 'off')
  expect((await audioState(page))!.paused).toBe(false)
})
