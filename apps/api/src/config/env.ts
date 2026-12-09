import path from 'node:path';
import { z } from 'zod';

const optionalSecret = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.string().min(1),
  // Browser origin. Mutating requests from any other Origin are rejected.
  APP_BASE_URL: z.url(),
  /** json: one object per line (default in production). pretty: coloured text (default otherwise). */
  LOG_FORMAT: z.enum(['json', 'pretty']).optional(),
  LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),
  // Hosted inference. Empty token = AI features report "not connected" instead of failing at boot.
  HF_TOKEN: z
    .string()
    .optional()
    .transform((v) => v?.trim() || undefined),
  MODEL_GATEWAY_BASE_URL: z.url().default('https://router.huggingface.co/v1'),
  // Embeddings: `${EMBEDDING_BASE_URL}/<model>/pipeline/feature-extraction` (Hugging Face hf-inference route).
  EMBEDDING_BASE_URL: z.url().default('https://router.huggingface.co/hf-inference/models'),
  // Other providers: each is "connected" only when its key (or base URL) is set. Keys never leave the server.
  OPENAI_API_KEY: optionalSecret,
  OPENAI_BASE_URL: z.url().default('https://api.openai.com/v1'),
  ANTHROPIC_API_KEY: optionalSecret,
  ANTHROPIC_BASE_URL: z.url().optional(),
  GEMINI_API_KEY: optionalSecret,
  GEMINI_BASE_URL: z.url().default('https://generativelanguage.googleapis.com/v1beta/openai'),
  // LiteLLM, Bedrock Access Gateway, Ollama, vLLM...: any OpenAI-compatible endpoint. The key is optional (local servers).
  OPENAI_COMPATIBLE_BASE_URL: z.url().optional(),
  OPENAI_COMPATIBLE_API_KEY: optionalSecret,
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
