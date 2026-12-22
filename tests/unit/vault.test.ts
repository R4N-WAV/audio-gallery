import { describe, expect, it } from 'vitest'
import { isVault, openVault, passwordProblem, sealVault } from '../../src/web/b2/vault.js'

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
  it('requires a long password', () => {
    expect(passwordProblem('short')).toMatch(/at least 12/)
    expect(passwordProblem('aaaaaaaaaaaaaaa')).toMatch(/easy to guess/)
    expect(passwordProblem('keep the second harmony')).toBeNull()
  })
  it('defaults to 600 000 iterations', async () => {
    expect((await sealVault(cfg, 'keep the second harmony')).iterations).toBe(600_000)
  })
})
