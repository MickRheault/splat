import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, devices } from '@playwright/test'

const PREVIEW_URL = 'http://127.0.0.1:4173'
const PREVIEW_COMMAND = 'npx vite preview --host 127.0.0.1 --port 4173 --strictPort'
const hasBuiltBundle = existsSync(resolve(process.cwd(), 'dist', 'index.html'))

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: PREVIEW_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'Mobile Chromium (Pixel 7)',
      use: { ...devices['Pixel 7'] },
    },
    {
      name: 'Mobile WebKit (iPhone 14)',
      use: { ...devices['iPhone 14'] },
    },
  ],
  webServer: {
    command: hasBuiltBundle ? PREVIEW_COMMAND : `npm run build && ${PREVIEW_COMMAND}`,
    url: PREVIEW_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
})
