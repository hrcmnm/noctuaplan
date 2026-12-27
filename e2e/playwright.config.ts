import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  outputDir: '/results/artifacts',
  globalSetup: './wait-for-app.ts',
  // One worker and no retries: every run does the same things in the same order.
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: 'list',
  use: {
    baseURL: process.env.BASE_URL,
    viewport: { width: 1600, height: 900 },
    locale: 'en-US',
    timezoneId: 'UTC',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
})
