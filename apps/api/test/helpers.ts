import 'reflect-metadata';
import os from 'node:os';
import path from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { createPrismaClient, type PrismaClient } from '@companyai/database';
import { ModelGateway, type ChatRequest, type ChatResult, type ImageRequest, type ImageResult, type ModelRef, type StreamChunk } from '../src/ai/model-gateway';
import { AppModule } from '../src/app.module';
import { hashPassword } from '../src/auth/password';
import { ENV, loadEnv } from '../src/config/env';
import { configureApp } from '../src/main';

try {
  process.loadEnvFile(path.resolve(__dirname, '../../../.env'));
} catch {
  /* CI sets env directly */
}
export const DB_URL = process.env.DATABASE_URL_TEST!;
/** 1x1 transparent PNG. */
export const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
export const ORIGIN = 'http://localhost:3000';
export const PW = 'integration-test-password';

/** Real model calls never happen in tests: pass a ScriptedGateway to drive the AI. */
export class ScriptedGateway extends ModelGateway {
  connected = true;
  readonly requests: ChatRequest[] = [];
  private script: ((req: ChatRequest) => ChatResult)[] = [];

  /** Queue the model's next answers; each sees the request (e.g. to read the last tool result). */
  next(...steps: ((req: ChatRequest) => ChatResult)[]) {
    this.script.push(...steps);
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    this.requests.push(req);
    const step = this.script.shift();
    if (!step) throw new Error('ScriptedGateway: no scripted answer left');
    return step(req);
  }

  /** Deterministic bag-of-words vectors: texts sharing words are similar. Set `embedFails` to simulate a provider error. */
  embedFails = false;
  readonly embedded: string[][] = [];
  /** Which provider model id each embedding call went to, with its inputs. */
  readonly embeddedBy: { model: string; inputs: string[] }[] = [];
  async embed(model: ModelRef, inputs: string[]): Promise<number[][]> {
    this.embedded.push(inputs);
    this.embeddedBy.push({ model: model.modelId, inputs });
    if (this.embedFails) throw new Error('embedding provider down');
    return inputs.map((t) => {
      const v = new Array<number>(64).fill(0);
      for (const w of t.toLowerCase().match(/[a-z]{3,}/g) ?? []) v[[...w].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 64, 7)] += 1;
      return v;
    });
  }

  /** Returns a tiny valid PNG per request; set `imageFails` to simulate a provider error, `imageDelayMs` for slow generations. */
  imageFails = false;
  imageDelayMs = 0;
  readonly images: ImageRequest[] = [];
  async generateImage(req: ImageRequest, signal: AbortSignal): Promise<ImageResult> {
    this.images.push(req);
    if (this.imageDelayMs) await new Promise((r) => setTimeout(r, this.imageDelayMs));
    signal.throwIfAborted();
    if (this.imageFails) throw new Error('image provider down');
    return { bytes: Buffer.from(TINY_PNG, 'base64'), mimeType: 'image/png' };
  }

  /** Streams the next scripted answer in 3 chunks, `chunkDelayMs` apart (set it to test Stop). */
  chunkDelayMs = 0;
  async *stream(req: Omit<ChatRequest, 'tools'>, signal: AbortSignal): AsyncGenerator<StreamChunk> {
    const text = (await this.chat(req)).content ?? '';
    const size = Math.ceil(text.length / 3) || 1;
    for (let i = 0; i < text.length; i += size) {
      if (this.chunkDelayMs) await new Promise((r) => setTimeout(r, this.chunkDelayMs));
      signal.throwIfAborted();
      yield { delta: text.slice(i, i + size) };
    }
    yield { usage: { promptTokens: 10, completionTokens: 3 } };
  }
}
export const say = (content: string) => (): ChatResult => ({ content, toolCalls: [] });
export const call = (name: string, args: object, id = `call_${name}_${Math.random().toString(36).slice(2, 8)}`) => (): ChatResult => ({
  content: null,
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }],
});

export async function buildApp(loginLimit = 1000, gateway: ModelGateway = new ScriptedGateway(), extraEnv: Record<string, string> = {}) {
  const env = loadEnv({ DATABASE_URL: DB_URL, APP_BASE_URL: ORIGIN, LOGIN_RATE_LIMIT_PER_MINUTE: String(loginLimit), NODE_ENV: 'test', STORAGE_DIR: path.join(os.tmpdir(), 'companyai-int-documents'), ...extraEnv });
  const mod = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(ENV).useValue(env).overrideProvider(ModelGateway).useValue(gateway).compile();
  const app = mod.createNestApplication<NestExpressApplication>({ bodyParser: false });
  configureApp(app, env);
  await app.init();
  return app;
}

export function testDb(): PrismaClient {
  if (!new URL(DB_URL).pathname.endsWith('_test')) throw new Error('Refusing to run against a non-test database');
  return createPrismaClient(DB_URL);
}

export async function resetDb(db: PrismaClient) {
  await db.$executeRawUnsafe(
    'TRUNCATE creative_jobs, creative_assets, usage_events, model_prices, usage_limits, audit_logs, sessions, document_chunks, documents, conversation_guidelines, chat_messages, conversations, guideline_rules, guideline_versions, guidelines, admin_actions, admin_messages, admin_conversations, ai_models, agent_shares, agent_versions, agents, project_departments, project_members, projects, user_departments, user_roles, users, departments, role_permissions, roles, permissions, organizations CASCADE',
  );
}

export async function createUser(db: PrismaClient, organizationId: string, email: string, role: string) {
  const r = await db.role.findUniqueOrThrow({ where: { key: role } });
  return db.user.create({ data: { organizationId, email, name: email, passwordHash: await hashPassword(PW), roles: { create: { roleId: r.id } } } });
}

/** Signs in and returns the session cookie header. */
export async function login(app: NestExpressApplication, email: string, password = PW) {
  const res = await request(app.getHttpServer()).post('/auth/login').set('Origin', ORIGIN).send({ email, password });
  if (res.status !== 204) throw new Error(`login ${email} failed: ${res.status}`);
  return res.headers['set-cookie'] as unknown as string[];
}
