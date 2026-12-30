import { defineConfig, devices } from '@playwright/test';

const E2E_PORT = Number(process.env.E2E_PORT || 4021);
const BASE_URL = `http://127.0.0.1:${E2E_PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30000,
  expect: {
    timeout: 10000,
  },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
      },
    },
    {
      name: 'firefox',
      testMatch: /mobile-pwa-accessibility\.spec\.ts/,
      use: {
        ...devices['Desktop Firefox'],
      },
    },
    {
      name: 'webkit',
      testMatch: /mobile-pwa-accessibility\.spec\.ts/,
      use: {
        ...devices['Desktop Safari'],
      },
    },
  ],
  webServer: {
    command: 'node dist/server/index.cjs',
    url: `${BASE_URL}/api/live`,
    reuseExistingServer: false,
    timeout: 30000,
    env: {
      NODE_ENV: 'development',
      IS_E2E_TEST: 'true',
      SERVE_STATIC_CLIENT: 'true',
      PORT: String(E2E_PORT),
      DEMO_MODE: 'true',
      LOG_LEVEL: 'warn',
      SESSION_SECRET: 'playwright_e2e_test_secret_32_characters_minimum_2026',
      SQLITE_STORAGE_DIR: '/tmp/cipherledger-playwright-e2e',
      DATABASE_URL: process.env.E2E_DATABASE_URL || '',
    },
  },
});
