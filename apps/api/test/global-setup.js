// Applies migrations to the TEST database before integration tests. Refuses to touch any other database.
const { execSync } = require('node:child_process');
const path = require('node:path');

module.exports = async () => {
  try {
    process.loadEnvFile(path.resolve(__dirname, '../../../.env'));
  } catch {
    /* CI sets env directly */
  }
  const url = process.env.DATABASE_URL_TEST;
  if (!url || !new URL(url).pathname.endsWith('_test')) {
    throw new Error('DATABASE_URL_TEST must be set and point to a database whose name ends in _test');
  }
  const out = execSync('pnpm exec prisma migrate deploy', {
    cwd: path.resolve(__dirname, '../../../packages/database'),
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
  });
  if (!/_test"/.test(out)) throw new Error('migrate deploy did not target the test database');
};
