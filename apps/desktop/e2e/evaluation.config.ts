import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: 'global-library.targeted.ts',
  workers: 1,
  retries: 0,
  timeout: 300_000,
  outputDir: '../../../tmp/evaluation/global-library/playwright',
})
