import { describe, expect, it, vi } from 'vitest'
import { isVault, openVault, passwordProblem, githubPublishUrl, sealVault } from '../../src/web/b2/vault.js'

const cfg = { endpoint: 's3.eu-central-003.backblazeb2.com', bucket: 'my-gallery', keyId: '0051234567890abcdef0000001', appKey: 'K005abcdefghijklmnopqrstuvwxyz012' }

import { validateConfig } from '../../src/web/b2/config.js'
describe('storage settings', () => {
  it('accepts B2 bucket names with capital letters', () => {
    expect(validateConfig({ endpoint: 's3.eu-central-003.backblazeb2.com', bucket: 'Ranuj-Audio-Gallery-2026', keyId: '0051234567890abcdef0000001', appKey: 'K005abcdefghijklmnopqrstuvwxyz012' })).toBeNull()
    expect(validateConfig({ endpoint: 's3.eu-central-003.backblazeb2.com', bucket: 'has space', keyId: '0051234567890abcdef0000001', appKey: 'K005abcdefghijklmnopqrstuvwxyz012' })).toMatch(/bucket name/)
  })
})

describe('password vault', () => {
  it('round-trips with the right password and refuses a wrong one', async () => {
    const v = await sealVault(cfg, 'harmony on the night bus', 100_000)
    expect(isVault(v)).toBe(true)
    expect(JSON.stringify(v)).not.toContain(cfg.appKey)
    expect(JSON.stringify(v)).not.toContain(cfg.bucket)
    expect(await openVault(v, 'harmony on the night bus')).toEqual(cfg)
    expect(await openVault(v, 'harmony on the night bus!')).toBeNull()
  })
  it('uses fresh salt and nonce every time', async () => {
    const a = await sealVault(cfg, 'harmony on the night bus', 100_000), b = await sealVault(cfg, 'harmony on the night bus', 100_000)
    expect(a.salt).not.toBe(b.salt); expect(a.iv).not.toBe(b.iv); expect(a.data).not.toBe(b.data)
  })
  it('fills in the GitHub page completely, so nothing but the commit is left to do', async () => {
    const v = await sealVault(cfg, 'harmony on the night bus', 100_000)
    vi.stubGlobal('location', { hostname: 'r4n-wav.github.io', pathname: '/audio-gallery/' })
    const u = new URL(githubPublishUrl(v)!)
    vi.unstubAllGlobals()
    expect(u.origin + u.pathname).toBe('https://github.com/r4n-wav/audio-gallery/new/gh-pages')
    expect(u.searchParams.get('filename')).toBe('vault.json')
    expect(JSON.parse(u.searchParams.get('value')!)).toEqual(v)
    expect(u.href).not.toContain(cfg.appKey)
  })
  it('requires 8 characters and refuses the obvious ones', () => {
    expect(passwordProblem('short')).toMatch(/at least 8/)
    expect(passwordProblem('aaaaaaaaaaaaaaa')).toMatch(/easy to guess/)
    expect(passwordProblem('keep the second harmony')).toBeNull()
    expect(passwordProblem('harmon7')).toMatch(/at least 8/)
    expect(passwordProblem('harmony7')).toBeNull()
    for (const p of ['12345678', '22121998', 'password1']) expect(passwordProblem(p)).toMatch(/easy to guess/)
  })
  it('defaults to 600 000 iterations', async () => {
    expect((await sealVault(cfg, 'keep the second harmony')).iterations).toBe(600_000)
  })
})
