import path from 'node:path';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.string().min(1),
  // Browser origin. Mutating requests from any other Origin are rejected.
  APP_BASE_URL: z.url(),
  LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),
  // Hosted inference. Empty token = AI features report "not connected" instead of failing at boot.
  HF_TOKEN: z
    .string()
    .optional()
    .transform((v) => v?.trim() || undefined),
  MODEL_GATEWAY_BASE_URL: z.url().default('https://router.huggingface.co/v1'),
  // Embeddings: `${EMBEDDING_BASE_URL}/<model>/pipeline/feature-extraction` (Hugging Face hf-inference route).
  EMBEDDING_BASE_URL: z.url().default('https://router.huggingface.co/hf-inference/models'),
  // Uploaded files. Default: <repo>/storage/documents.
  STORAGE_DIR: z.string().min(1).default(path.resolve(__dirname, '../../../../storage/documents')),
});

export type Env = z.infer<typeof envSchema>;

export const ENV = Symbol('ENV');

/** Fails fast at boot. Error text lists variable names only, never values. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}
