import { defineConfig } from '@playwright/test'

// Serverless (GitHub Pages) build against an in-memory S3-compatible stand-in for Backblaze B2.
export default defineConfig({
  testDir: 'tests/e2e-b2',
  timeout: 120_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4432', trace: 'off' },
  webServer: { command: 'node scripts/b2-e2e-server.mjs', url: 'http://127.0.0.1:4432/', reuseExistingServer: false, timeout: 30_000 },
})
