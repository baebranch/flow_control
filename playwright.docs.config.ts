import { defineConfig } from '@playwright/test';

// Not part of CI: `npm run docs:screenshots` regenerates docs/images from the real app.
export default defineConfig({
  testDir: 'tests/docs',
  timeout: 120_000,
  workers: 1,
  reporter: [['list']],
});
