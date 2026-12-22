import { test, expect } from '@playwright/test'

test('a connected device says so until other devices can sign in, and confirms when they can', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await p.route('**/vault.json*', (r) => r.fulfill({ status: 404, body: '' })) // nothing published yet
  await p.goto('/')
  await p.getByLabel('S3 endpoint').fill('http://127.0.0.1:4431')
  await p.getByLabel('Bucket name').fill('test-audio-gallery')
  await p.getByLabel('keyID').fill('KEYIDTEST0000001')
  await p.getByLabel('applicationKey').fill('SECRETtestsecretTESTsecret0001')
  await p.getByRole('button', { name: 'Connect' }).click()
  await p.getByRole('button', { name: 'Skip for now' }).click()

  const banner = p.getByText(/Other devices can’t sign in yet/)
  await expect(banner).toBeVisible()
  await p.reload()
  await expect(banner).toBeVisible() // it does not go away until the job is done
  await p.getByRole('button', { name: 'Set a password' }).click()
  await p.getByLabel('Gallery password').fill('keep the second harmony')
  await p.getByLabel('Type it again').fill('keep the second harmony')
  await p.getByRole('button', { name: 'Save password' }).click()
  await expect(p.getByText(/Waiting for the sign-in to go live/)).toBeVisible()
  await expect(p.getByText(/Every device can now sign in/)).toHaveCount(0)

  await p.unroute('**/vault.json*') // the commit has been published
  await expect(p.getByText(/Every device can now sign in/)).toBeVisible({ timeout: 15_000 })
  await p.keyboard.press('Escape')
  await expect(banner).toHaveCount(0)

  // Another computer: only the password.
  const other = await browser.newContext()
  const q = await other.newPage()
  await q.goto('/')
  await expect(q.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await q.getByLabel('Gallery password').fill('keep the second harmony')
  await q.getByRole('button', { name: 'Sign in' }).click()
  await expect(q.getByText('Signed in. This device now shows your gallery.')).toBeVisible()
  await q.reload()
  await expect(q.getByRole('button', { name: 'Add audio' })).toBeVisible() // once per browser
  await other.close(); await ctx.close()
})
