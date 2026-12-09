import { defineConfig } from 'prisma/config';

// Dev convenience: load the repo-root .env if present (CI/servers set the env directly).
try {
  process.loadEnvFile('../../.env');
} catch {
  /* no .env file */
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
