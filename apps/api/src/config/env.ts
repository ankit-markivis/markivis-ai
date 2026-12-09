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
  // Amazon Bedrock (Converse API). Connect with a Bedrock API key, or an IAM access key pair. Ambient AWS credentials are never used.
  BEDROCK_REGION: z.string().trim().min(1).default('us-east-1'),
  BEDROCK_ENDPOINT: z.url().optional(),
  BEDROCK_API_KEY: optionalSecret,
  BEDROCK_ACCESS_KEY_ID: optionalSecret,
  BEDROCK_SECRET_ACCESS_KEY: optionalSecret,
  BEDROCK_SESSION_TOKEN: optionalSecret,
  // Google Vertex AI (Gemini through the OpenAI-compatible endpoint). Needs a project and a service-account JSON file path.
  VERTEX_PROJECT_ID: z.string().trim().min(1).optional(),
  VERTEX_LOCATION: z.string().trim().regex(/^[a-z0-9-]+$/, 'Use a region such as us-central1, or "global"').default('us-central1'),
  VERTEX_CREDENTIALS_FILE: z.string().trim().min(1).optional(),
  // LiteLLM, Ollama, vLLM...: any OpenAI-compatible endpoint. The key is optional (local servers).
  OPENAI_COMPATIBLE_BASE_URL: z.url().optional(),
  OPENAI_COMPATIBLE_API_KEY: optionalSecret,
  // Uploaded files. Default: <repo>/storage/documents.
  STORAGE_DIR: z.string().min(1).default(path.resolve(__dirname, '../../../../storage/documents')),
  // Where files live: "local" (STORAGE_DIR on this machine) or "s3" (AWS S3, or any S3-compatible server such as LocalStack or MinIO).
  STORAGE_BACKEND: z.enum(['local', 's3']).default('local'),
  S3_BUCKET: z.string().trim().min(3).optional(),
  S3_REGION: z.string().trim().min(1).default('us-east-1'),
  // Only for emulators and compatible servers (e.g. http://localhost:4566). Leave unset for real AWS.
  S3_ENDPOINT: z.url().optional(),
  // Optional folder inside the bucket, without slashes at the ends.
  S3_PREFIX: z.string().trim().regex(/^(?!(.*\/)?\.{1,2}(\/|$))[\w.-]+(\/[\w.-]+)*$/, 'Use letters, digits, ".", "_", "-" and "/" between names').optional(),
  // Optional: on AWS leave both unset so the task/instance role is used. Emulators accept any value (e.g. "test").
  S3_ACCESS_KEY_ID: optionalSecret,
  S3_SECRET_ACCESS_KEY: optionalSecret,
}).superRefine((v, ctx) => {
  if (v.STORAGE_BACKEND === 's3' && !v.S3_BUCKET) ctx.addIssue({ code: 'custom', path: ['S3_BUCKET'], message: 'Required when STORAGE_BACKEND=s3' });
  if (!!v.BEDROCK_ACCESS_KEY_ID !== !!v.BEDROCK_SECRET_ACCESS_KEY) ctx.addIssue({ code: 'custom', path: ['BEDROCK_SECRET_ACCESS_KEY'], message: 'Set both BEDROCK_ACCESS_KEY_ID and BEDROCK_SECRET_ACCESS_KEY, or neither' });
  if (!!v.VERTEX_PROJECT_ID !== !!v.VERTEX_CREDENTIALS_FILE) ctx.addIssue({ code: 'custom', path: ['VERTEX_CREDENTIALS_FILE'], message: 'Set both VERTEX_PROJECT_ID and VERTEX_CREDENTIALS_FILE, or neither' });
  if (!!v.S3_ACCESS_KEY_ID !== !!v.S3_SECRET_ACCESS_KEY) ctx.addIssue({ code: 'custom', path: ['S3_SECRET_ACCESS_KEY'], message: 'Set both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or neither' });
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
