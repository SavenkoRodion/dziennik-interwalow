import {defineConfig, devices} from '@playwright/test';

const ci = !!process.env.CI;
const baseURL = 'http://127.0.0.1:4173/dziennik-interwalow/';

export default defineConfig({
  testDir: './tests/e2e',
  forbidOnly: ci,
  failOnFlakyTests: ci,
  retries: ci ? 1 : 0,
  workers: 1,
  reporter: [
    ['list'], ['html', {open: 'never'}],
    ...(ci ? [['json', {outputFile: 'test-results/results.json'}]] : []),
  ],
  use: {
    baseURL,
    timezoneId: 'Europe/Warsaw',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {name: 'desktop', use: {...devices['Desktop Chrome']}, grepInvert: /@phone/},
    {name: 'telefon', use: {...devices['Pixel 7']}, grepInvert: /@desktop/},
  ],
  webServer: {
    command: 'node tools/serve_e2e.mjs',
    url: baseURL,
  },
});
