import { execSync } from 'node:child_process';
import path from 'node:path';

/** Resets the TEST database (the script refuses anything not named *_test) and seeds the E2E Super Admin. */
export default function globalSetup() {
  execSync('pnpm exec tsx src/cli/reset-test-db.ts', {
    cwd: path.resolve(__dirname, '../../api'),
    env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL_TEST },
    stdio: 'inherit',
  });
}
