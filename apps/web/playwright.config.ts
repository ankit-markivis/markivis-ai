import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

// E2E runs its own API (3101) + web (3100) against the TEST database, so dev servers and dev data are untouched.
try {
  process.loadEnvFile('../../.env');
} catch {
  /* CI sets env directly */
}
const testDb = process.env.DATABASE_URL_TEST ?? '';
export const E2E = { admin: 'erin.admin@e2e.test', password: 'e2e-admin-password-1' };
process.env.E2E_ADMIN_EMAIL = E2E.admin;
process.env.E2E_ADMIN_PASSWORD = E2E.password;

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  workers: 1, // tests share one database
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:3100', channel: 'chrome', trace: 'retain-on-failure' }, // installed Chrome: no browser download
  webServer: [
    {
      command: 'pnpm run build && node dist/main.js',
      cwd: '../api',
      url: 'http://127.0.0.1:3101/health/ready',
      env: {
        DATABASE_URL: testDb,
        API_PORT: '3101',
        APP_BASE_URL: 'http://localhost:3100',
        LOGIN_RATE_LIMIT_PER_MINUTE: '200',
        NODE_ENV: 'test',
        // E2E uploads stay out of the dev storage folder.
        STORAGE_DIR: path.join(os.tmpdir(), 'companyai-e2e-documents'),
        // Never a real provider in E2E: the fake model below.
        HF_TOKEN: 'e2e-fake-token',
        MODEL_GATEWAY_BASE_URL: 'http://127.0.0.1:3199/v1',
        EMBEDDING_BASE_URL: 'http://127.0.0.1:3199/hf',
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'node e2e/fake-model.mjs',
      url: 'http://127.0.0.1:3199/health',
      reuseExistingServer: false,
    },
    {
      command: 'pnpm exec next dev -p 3100',
      url: 'http://localhost:3100/login',
      env: { API_INTERNAL_URL: 'http://127.0.0.1:3101', NEXT_DIST_DIR: '.next-e2e' },
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
