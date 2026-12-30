import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    testTimeout: 15000,
    hookTimeout: 15000,
    env: {
      NODE_ENV: 'test',
      IS_INTEGRATION_TEST: 'true',
      LOG_LEVEL: 'silent',
      SQLITE_STORAGE_DIR: '/tmp/cipherledger-vitest-smoke',
    },
  },
});
