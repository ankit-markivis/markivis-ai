import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import type { AuditLogView, ModelPriceView, SystemHealth, UsageLimitView, UsageReport } from '@companyai/shared';
import { seedReferenceData } from '../src/seed';
import { buildApp, createUser, login, ORIGIN, resetDb, say, ScriptedGateway, testDb } from './helpers';

let db: PrismaClient;
let app: NestExpressApplication;
const ai = new ScriptedGateway();
const ids: Record<string, string> = {};
const cookies: Record<string, string[]> = {};
let org: string;
let project: string;
let model: string;
let design: string;

const http = () => request(app.getHttpServer());
const as = (who: string) => ({
  get: (url: string) => http().get(url).set('Cookie', cookies[who]),
  post: (url: string, body: object = {}) => http().post(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  patch: (url: string, body: object) => http().patch(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  del: (url: string) => http().delete(url).set('Origin', ORIGIN).set('Cookie', cookies[who]),
});
const today = () => new Date().toISOString().slice(0, 10);
const chat = async (who: string, body: object = {}) => (await as(who).post('/chat/conversations', body).expect(201)).body.id as string;
const send = (who: string, conv: string, content = 'hello') => as(who).post(`/chat/conversations/${conv}/messages`, { content }).buffer(true);
const events = () => db.usageEvent.findMany({ where: { organizationId: org }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  db = testDb();
  await resetDb(db);
  org = await seedReferenceData(db, 'Usage Co');
  const other = await seedReferenceData(db, 'Elsewhere');
  const users = { boss: 'SUPER_ADMIN', member: 'TEAM_MEMBER', mate: 'TEAM_MEMBER' } as const;
  for (const [k, role] of Object.entries(users)) ids[k] = (await createUser(db, org, `${k}@usage.co`, role)).id;
  ids.outsider = (await createUser(db, other, 'outsider@else.co', 'SUPER_ADMIN')).id;
  design = (await db.department.findFirstOrThrow({ where: { organizationId: org, key: 'design' } })).id;
  await db.userDepartment.create({ data: { organizationId: org, userId: ids.mate, departmentId: design } });
  project = (await db.project.create({ data: { organizationId: org, name: 'Client ABC', kind: 'CLIENT', createdById: ids.boss } })).id;
  for (const u of ['member', 'mate']) await db.projectMember.create({ data: { organizationId: org, projectId: project, userId: ids[u], role: 'MEMBER', addedById: ids.boss } });
  model = (await db.aiModel.create({ data: { organizationId: org, modelId: 'acme/chat', label: 'Acme Chat', capabilities: ['CHAT'], isChatDefault: true, createdById: ids.boss } })).id;
  app = await buildApp(1000, ai);
  for (const k of [...Object.keys(users), 'outsider']) cookies[k] = await login(app, k === 'outsider' ? 'outsider@else.co' : `${k}@usage.co`);
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

describe('usage events', () => {
  it('records each chat answer with tokens, project and model, but never the prompt or answer', async () => {
    const conv = await chat('member', { projectId: project });
    ai.next(say('A secret answer'));
    expect((await send('member', conv, 'my confidential question')).status).toBe(200);
    const [e] = await events();
    expect(e).toMatchObject({ userId: ids.member, projectId: project, aiModelId: model, provider: 'huggingface', modelId: 'acme/chat', kind: 'CHAT', status: 'SUCCESS', promptTokens: 10, completionTokens: 3, estimatedCost: null });
    expect(JSON.stringify(e)).not.toMatch(/confidential|secret answer/);
  });

  it('records failures with a short code only', async () => {
    const conv = await chat('member');
    ai.next(() => {
      throw new Error('provider exploded with the user prompt inside');
    });
    await send('member', conv);
    const e = (await events()).at(-1)!;
    expect(e).toMatchObject({ status: 'FAILED', errorCode: 'Error' });
  });

  it('usage rows cannot be changed or deleted', async () => {
    const [e] = await events();
    await expect(db.usageEvent.update({ where: { id: e.id }, data: { promptTokens: 0 } })).rejects.toThrow(/append-only/);
    await expect(db.usageEvent.delete({ where: { id: e.id } })).rejects.toThrow(/append-only/);
  });
});

describe('prices', () => {
  it('estimates cost from the price in effect; old prices stay in history and never change', async () => {
    await as('member').post(`/models/${model}/prices`, { inputPerMillion: 1 }).expect(403);
    await as('outsider').post(`/models/${model}/prices`, { inputPerMillion: 1 }).expect(404);
    await as('boss').post(`/models/${model}/prices`, { inputPerMillion: -1 }).expect(400);
    await as('boss').post(`/models/${model}/prices`, { inputPerMillion: 1000, outputPerMillion: 2000, currency: 'eur', effectiveFrom: '2020-01-01T00:00:00Z' }).expect(201);
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const list = (await as('boss').post(`/models/${model}/prices`, { inputPerMillion: 9999, effectiveFrom: future }).expect(201)).body as ModelPriceView[];
    expect(list.map((p) => [p.inputPerMillion, p.active])).toEqual([
      ['9999', false],
      ['1000', true],
    ]);
    const conv = await chat('member');
    ai.next(say('ok'));
    await send('member', conv);
    const e = (await events()).at(-1)!;
    // 10 prompt tokens * 1000/M + 3 completion tokens * 2000/M
    expect(e.estimatedCost?.toString()).toBe('0.016');
    expect(e.currency).toBe('EUR');
    const p = await db.modelPrice.findFirstOrThrow({ where: { aiModelId: model } });
    await expect(db.modelPrice.update({ where: { id: p.id }, data: { inputPerMillion: 0 } })).rejects.toThrow(/immutable/);
  });
});

describe('limits', () => {
  afterEach(() => db.usageLimit.deleteMany({ where: { organizationId: org } }));

  it('only model admins manage limits; targets must be in the organization', async () => {
    await as('member').get('/admin/limits').expect(403);
    await as('boss').post('/admin/limits', { scope: 'DEPARTMENT', metric: 'REQUESTS', period: 'DAY', amount: 5 }).expect(400);
    await as('boss').post('/admin/limits', { scope: 'USER', targetId: ids.outsider, metric: 'REQUESTS', period: 'DAY', amount: 5 }).expect(404);
    await as('boss').post('/admin/limits', { scope: 'ORGANIZATION', metric: 'REQUESTS', period: 'MONTH', amount: 1000 }).expect(201);
    await as('boss').post('/admin/limits', { scope: 'ORGANIZATION', metric: 'REQUESTS', period: 'MONTH', amount: 5 }).expect(409);
    const [l] = (await as('boss').get('/admin/limits').expect(200)).body as UsageLimitView[];
    expect(l).toMatchObject({ targetLabel: 'Whole organization', used: String((await events()).length) });
    await as('outsider').del(`/admin/limits/${l.id}`).expect(404);
    await as('boss').del(`/admin/limits/${l.id}`).expect(204);
  });

  it('a default per-user limit blocks the next call with a clear 429; a user-specific limit replaces it', async () => {
    await as('boss').post('/admin/limits', { scope: 'USER', metric: 'REQUESTS', period: 'DAY', amount: 1 }).expect(201);
    const conv = await chat('member');
    const before = (await events()).length;
    const res = await send('member', conv);
    expect(res.status).toBe(429);
    expect(res.body.message).toMatch(/^Your daily request limit is reached \(\d+ of 1\)\. It resets \d{4}-/);
    expect((await events()).length).toBe(before); // nothing was sent to the model
    await as('boss').post('/admin/limits', { scope: 'USER', targetId: ids.member, metric: 'REQUESTS', period: 'DAY', amount: 100 }).expect(201);
    ai.next(say('ok'));
    expect((await send('member', conv)).status).toBe(200);
  });

  it('department and project limits apply to their members and chats only', async () => {
    await db.usageEvent.create({ data: { organizationId: org, userId: ids.mate, provider: 'huggingface', modelId: 'acme/chat', kind: 'CHAT', status: 'SUCCESS', promptTokens: 5, latencyMs: 1 } });
    await as('boss').post('/admin/limits', { scope: 'DEPARTMENT', targetId: design, metric: 'TOKENS', period: 'MONTH', amount: 1 }).expect(201);
    expect((await send('mate', await chat('mate'))).status).toBe(429);
    ai.next(say('ok'));
    expect((await send('member', await chat('member'))).status).toBe(200); // not in Design
    await db.usageLimit.deleteMany({ where: { organizationId: org } });

    await as('boss').post('/admin/limits', { scope: 'PROJECT', targetId: project, metric: 'REQUESTS', period: 'DAY', amount: 1 }).expect(201);
    const projectChat = await chat('mate', { projectId: project });
    expect((await send('mate', projectChat)).status).toBe(429);
    ai.next(say('ok'));
    expect((await send('mate', await chat('mate'))).status).toBe(200); // outside the project
  });

  it('image limits do not block chat', async () => {
    await as('boss').post('/admin/limits', { scope: 'ORGANIZATION', metric: 'IMAGES', period: 'DAY', amount: 1 }).expect(201);
    await db.usageEvent.create({ data: { organizationId: org, userId: ids.boss, provider: 'huggingface', modelId: 'x/img', kind: 'IMAGE', status: 'SUCCESS', images: 1, latencyMs: 1 } });
    ai.next(say('ok'));
    expect((await send('member', await chat('member'))).status).toBe(200);
  });
});

describe('model access by role', () => {
  it('a model restricted to Super Admins is invisible and unusable for others', async () => {
    const vip = (await db.aiModel.create({ data: { organizationId: org, modelId: 'acme/vip', label: 'VIP', capabilities: ['CHAT'], createdById: ids.boss } })).id;
    await as('boss').patch(`/models/${vip}`, { allowedRoles: ['SUPER_ADMIN'] }).expect(200);
    const options = (await as('member').get('/chat/models').expect(200)).body as { id: string }[];
    expect(options.map((o) => o.id)).not.toContain(vip);
    await as('member').post('/chat/conversations', { modelId: vip }).expect(400);
    expect(((await as('boss').get('/chat/models').expect(200)).body as { id: string }[]).map((o) => o.id)).toContain(vip);
  });
});

describe('analytics', () => {
  it('groups usage by user, project, model and day for analytics readers only', async () => {
    await as('member').get(`/analytics/usage?from=${today()}&to=${today()}`).expect(403);
    await as('boss').get(`/analytics/usage?from=${today()}&to=2000-01-01`).expect(400);
    await as('boss').get(`/analytics/usage?from=2000-01-01&to=${today()}`).expect(400); // more than a year
    const total = (await events()).length;
    const by = async (groupBy: string) => (await as('boss').get(`/analytics/usage?from=${today()}&to=${today()}&groupBy=${groupBy}`).expect(200)).body as UsageReport;
    const user = await by('user');
    expect(user.total.requests).toBe(total);
    expect(user.rows.find((r) => r.key === ids.member)).toMatchObject({ label: 'member@usage.co', failures: 1 });
    expect((await by('project')).rows.map((r) => r.label).sort()).toEqual(['Client ABC', 'No project']);
    const m = await by('model');
    expect(m.rows.find((r) => r.key === 'huggingface:acme/chat')?.label).toBe('Acme Chat');
    expect((await by('day')).rows).toHaveLength(1);
    expect((await by('department')).rows.map((r) => r.label)).toContain('Design');
    const other = (await as('outsider').get(`/analytics/usage?from=${today()}&to=${today()}`).expect(200)).body as UsageReport;
    expect(other.total.requests).toBe(0);
  });
});

describe('audit log and system health', () => {
  it('lists audit entries of the own organization, newest first, with paging and filters', async () => {
    await as('member').get('/admin/audit').expect(403);
    const page = (await as('boss').get('/admin/audit?action=usage_limit').expect(200)).body as { items: AuditLogView[] };
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((i) => i.action.startsWith('usage_limit'))).toBe(true);
    expect((await as('outsider').get('/admin/audit?action=usage_limit').expect(200)).body.items).toEqual([]);
    expect((await as('boss').get('/admin/audit?action=%25').expect(200)).body.items).toEqual([]); // % is literal, not a wildcard
    for (let i = 0; i < 55; i++) await db.auditLog.create({ data: { organizationId: org, actorId: ids.boss, action: 'test.bulk' } });
    const p1 = (await as('boss').get('/admin/audit?action=test.bulk').expect(200)).body as { items: AuditLogView[]; nextCursor: string };
    expect(p1.items).toHaveLength(50);
    const p2 = (await as('boss').get(`/admin/audit?action=test.bulk&cursor=${p1.nextCursor}`).expect(200)).body as { items: AuditLogView[]; nextCursor: string | null };
    expect(p2.items).toHaveLength(5);
    expect(p2.nextCursor).toBeNull();
  });

  it('reports system health without secrets', async () => {
    await as('member').get('/admin/system').expect(403);
    const h = (await as('boss').get('/admin/system').expect(200)).body as SystemHealth;
    expect(h.database.ok).toBe(true);
    expect(h.storage.ok).toBe(true);
    expect(h.providers).toHaveLength(5);
    expect(h.last24h.failures).toBeGreaterThan(0);
    expect(JSON.stringify(h)).not.toMatch(/hf_|sk-|password/i);
  });
});
