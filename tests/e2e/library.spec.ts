import { test, expect } from '@playwright/test'
import { audioState, copyAs, fx, sha, uploadFiles, waitReady, payload } from './util'

test.describe.configure({ mode: 'serial' })

test('mixed batch: each file succeeds or fails on its own, with reasons', async ({ page }) => {
  await page.goto('/')
  await page.locator('input[type=file][multiple]').setInputFiles([
    payload(fx('pcm16-44k1-mono.wav'), 'Batch good.wav'),
    payload(fx('pcm24-48k-stereo.wav'), 'Same name.wav'),
    payload(fx('pcm16-44k1-mono.wav'), 'Same name.wav'),
    payload(fx('empty.wav'), 'Zero.wav'),
    { name: 'Song.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('ID3 not supported') },
    payload(fx('truncated.wav'), 'Cut off.wav'),
  ])
  const tray = page.getByRole('region', { name: 'Uploads' })
  await expect(tray.getByText('Not added. The file is empty (0 bytes).')).toBeVisible()
  await expect(tray.getByText('Not added. Only WAV files are supported in this version.')).toBeVisible()
  await expect(tray.getByText(/Not added\. The file is cut short: its header says/)).toBeVisible({ timeout: 30_000 })
  await expect(tray.getByRole('button', { name: 'Choose another file' }).first()).toBeVisible()
  await waitReady(page, 'Batch good')
  await expect(page.getByRole('button', { name: 'Play Same name', exact: true })).toHaveCount(2, { timeout: 30_000 })
  await expect(page.getByRole('button', { name: /Cut off|Zero|Song/ })).toHaveCount(0)
})

test('rename and redate; Oslo gap refused; list order follows the gallery date', async ({ page }) => {
  await page.goto('/')
  await uploadFiles(page, [copyAs('pcm16-44k1-mono.wav', 'Mix 2.wav')])
  await waitReady(page, 'Mix 2')
  await page.getByRole('button', { name: 'More options for Mix 2' }).click()
  await page.getByRole('button', { name: 'Edit file' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit Mix 2' })
  await expect(edit.getByLabel('Title')).toHaveValue('Mix 2')
  await edit.getByLabel('Title').fill('நிலா பாடல் — Mix 10')
  await edit.getByLabel('Date').fill('2026-03-29')
  await edit.getByLabel('Time (24-hour)').fill('02:30')
  await expect(edit.getByText(/does not exist on 2026-03-29/)).toBeVisible()
  await edit.getByLabel('Time (24-hour)').fill('01:15')
  await edit.getByLabel('Type').selectOption('beat')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(edit).toBeHidden()
  const row = page.getByRole('listitem').filter({ hasText: 'நிலா பாடல் — Mix 10' })
  await expect(row).toContainText('29 Mar 2026 · 01:15')
  // Oldest first now puts it at the top.
  await page.getByLabel('Sort').selectOption('oldest')
  await expect(page.locator('.list .row-title').first()).toHaveText('நிலா பாடல் — Mix 10')
  // Search with Tamil and combined filters.
  await page.getByRole('searchbox').fill('பாடல் mix')
  await expect(page.locator('.list .row-title')).toHaveText(['நிலா பாடல் — Mix 10'])
  await page.getByRole('button', { name: 'Filters' }).click()
  const f = page.getByRole('dialog', { name: 'Filters' })
  await f.getByLabel('Demo').check()
  await expect(f.getByRole('button', { name: 'Show 0 recordings' })).toBeVisible()
  await f.getByLabel('Beat').check()
  await f.getByRole('button', { name: 'Show 1 recording' }).click()
  await expect(page.getByRole('button', { name: /Filters.*1 active|Filters/ })).toContainText('1')
  await page.getByRole('searchbox').fill('nothing like this')
  await expect(page.getByRole('heading', { name: 'No recordings match' })).toBeVisible()
  await page.getByRole('button', { name: 'Clear search and filters' }).click()
  await expect(page.getByRole('searchbox')).toHaveValue('')
})

test('replace while playing: old version keeps playing, explicit switch from zero, restore', async ({ page }) => {
  await page.goto('/')
  const a = copyAs('long-60s-48k-stereo.wav', 'Pinned.wav')
  await uploadFiles(page, [a])
  await waitReady(page, 'Pinned')
  await page.getByRole('button', { name: 'Play Pinned', exact: true }).click()
  await expect.poll(async () => (await audioState(page))?.t ?? 0).toBeGreaterThan(0.3)
  const oldSrc = (await audioState(page))!.src
  await page.getByRole('button', { name: 'More options for Pinned' }).click()
  await page.getByRole('button', { name: 'Edit file' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit Pinned' })
  await edit.locator('#replace-input').setInputFiles(payload(fx('pcm24-48k-stereo.wav'), 'Pinned v2.wav'))
  await expect(edit.getByText('Pinned v2.wav')).toBeVisible()
  await expect(edit.getByText('Pinned.wav').first()).toBeVisible()
  await edit.getByLabel('Title').fill('Pinned (new mix)')
  await page.getByRole('button', { name: 'Save changes and upload' }).click()
  const player = page.getByRole('region', { name: 'Player' })
  await expect(player.getByRole('button', { name: /New version available/ })).toBeVisible({ timeout: 60_000 })
  // Never label the old stream as the new mix: title changed but the stream is still the old revision.
  expect((await audioState(page))!.src).toBe(oldSrc)
  expect((await audioState(page))!.paused).toBe(false)
  await expect(player.locator('.transport-title')).toHaveText('Pinned')
  await player.getByRole('button', { name: /New version available/ }).click()
  await expect(player.locator('.transport-title')).toHaveText('Pinned (new mix)')
  await expect.poll(async () => (await audioState(page))!.src).not.toBe(oldSrc)
  const t = (await audioState(page))!.t
  expect(t).toBeLessThan(3)
  // Restore the first version from Previous versions.
  await page.getByRole('button', { name: 'More options for Pinned (new mix)' }).click()
  await page.getByRole('button', { name: 'Edit file' }).click()
  const edit2 = page.getByRole('dialog', { name: 'Edit Pinned (new mix)' })
  const old = edit2.getByRole('listitem').filter({ hasText: 'Pinned.wav' })
  await old.getByRole('button', { name: 'Restore' }).click()
  await old.getByRole('button', { name: 'Make current' }).click()
  await expect(edit2.getByRole('listitem').filter({ hasText: 'Pinned.wav' }).getByText('Current')).toBeVisible()
  const [dl] = await Promise.all([page.waitForEvent('download'), old.getByRole('link', { name: 'Download' }).click()])
  expect(sha((await dl.path())!)).toBe(sha(a))
})

test('keyboard: play from the row, menu Escape returns focus, no nested buttons', async ({ page }) => {
  await page.goto('/')
  await waitReady(page, 'Batch good')
  expect(await page.locator('button button').count()).toBe(0)
  const play = page.getByRole('button', { name: 'Play Batch good', exact: true })
  await play.focus()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await audioState(page))?.paused).toBe(false)
  await expect(page.getByRole('button', { name: 'Pause Batch good', exact: true }).first()).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'More options for Batch good' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Options for Batch good' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Comments/ })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'More options for Batch good' })).toBeFocused()
  expect((await audioState(page))!.paused).toBe(false) // menu never touched playback
  // Typing in search does not toggle playback.
  await page.getByRole('searchbox').fill('batch ')
  expect((await audioState(page))!.paused).toBe(false)
})
