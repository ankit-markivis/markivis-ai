import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import type { AdminActionView, AdminConversationDetail } from '@companyai/shared';
import { seedReferenceData } from '../src/seed';
import { buildApp, call, createUser, login, ORIGIN, resetDb, say, ScriptedGateway, testDb } from './helpers';

let db: PrismaClient;
let app: NestExpressApplication;
const ai = new ScriptedGateway();
const ids: Record<string, string> = {};
const cookies: Record<string, string[]> = {};
let org: string;

const http = () => request(app.getHttpServer());
const as = (who: string) => ({
  get: (url: string) => http().get(url).set('Cookie', cookies[who]),
  post: (url: string, body: object = {}) => http().post(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  patch: (url: string, body: object) => http().patch(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
});
const actions = (c: AdminConversationDetail) => c.items.flatMap((i) => (i.type === 'action' ? [i.action] : []));
const lastAction = (c: AdminConversationDetail): AdminActionView => actions(c).at(-1)!;
/** The content of the last tool message the model was sent. */
const lastToolResult = () => {
  const msgs = ai.requests.at(-1)!.messages;
  const m = [...msgs].reverse().find((x) => x.role === 'tool');
  return JSON.parse((m as { content: string }).content);
};

beforeAll(async () => {
  db = testDb();
  await resetDb(db);
  org = await seedReferenceData(db, 'AI Co');
  const other = await seedReferenceData(db, 'Elsewhere');
  const users = { boss: 'SUPER_ADMIN', boss2: 'SUPER_ADMIN', pa: 'PROJECT_ADMIN', member: 'TEAM_MEMBER' } as const;
  for (const [k, role] of Object.entries(users)) ids[k] = (await createUser(db, org, `${k}@ai.co`, role)).id;
  ids.outsider = (await createUser(db, other, 'outsider@else.co', 'SUPER_ADMIN')).id;
  app = await buildApp(1000, ai);
  for (const k of [...Object.keys(users), 'outsider']) cookies[k] = await login(app, k === 'outsider' ? 'outsider@else.co' : `${k}@ai.co`);
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

describe('access and setup', () => {
  it('only Super Admins reach the Admin AI and the model registry', async () => {
    for (const who of ['pa', 'member']) {
      await as(who).get('/admin-ai/status').expect(403);
      await as(who).post('/admin-ai/conversations', { content: 'hi' }).expect(403);
      await as(who).get('/models').expect(403);
    }
  });

  it('needs an Admin AI model that supports tools; only one per organization', async () => {
    await as('boss').post('/admin-ai/conversations', { content: 'hi' }).expect(409);
    await as('boss').post('/models', { modelId: 'not a model id', label: 'x', capabilities: ['CHAT'] }).expect(400);
    const plain = (await as('boss').post('/models', { modelId: 'acme/chat-only', label: 'Chat only', capabilities: ['CHAT'] }).expect(201)).body;
    await as('boss').patch(`/models/${plain.id}`, { isAdminAi: true }).expect(400);
    const a = (await as('boss').post('/models', { modelId: 'acme/tools-a', label: 'A', capabilities: ['CHAT', 'TOOLS'] }).expect(201)).body;
    const b = (await as('boss').post('/models', { modelId: 'acme/tools-b:fast', label: 'B', capabilities: ['CHAT', 'TOOLS'] }).expect(201)).body;
    await as('boss').post('/models', { modelId: 'acme/tools-a', label: 'dup', capabilities: ['CHAT'] }).expect(409);
    await as('boss').patch(`/models/${a.id}`, { isAdminAi: true }).expect(200);
    await as('boss').patch(`/models/${b.id}`, { isAdminAi: true }).expect(200);
    const list = (await as('boss').get('/models').expect(200)).body as { modelId: string; isAdminAi: boolean }[];
    expect(list.filter((m) => m.isAdminAi).map((m) => m.modelId)).toEqual(['acme/tools-b:fast']);
    await as('outsider').get('/models').expect(200).expect([]); // other organization's registry is separate
    expect((await as('boss').get('/admin-ai/status').expect(200)).body).toEqual({ connected: true, model: { label: 'B', modelId: 'acme/tools-b:fast' } });
  });

  it('reports a missing provider token instead of calling the model', async () => {
    ai.connected = false;
    await as('boss').post('/admin-ai/conversations', { content: 'hi' }).expect(503);
    ai.connected = true;
    expect(await db.adminConversation.count()).toBe(0);
  });
});

describe('lookups', () => {
  it('runs lookups immediately and sends results back to the model, with the registry model id', async () => {
    ai.next(call('find_users', { query: 'member' }), say('Found member@ai.co.'));
    const res = await as('boss').post('/admin-ai/conversations', { content: 'Who is the member?' }).expect(201);
    const c = res.body as AdminConversationDetail;
    expect(c.items.map((i) => i.type)).toEqual(['message', 'lookup', 'message']);
    expect(lastToolResult().data[0]).toMatchObject({ email: 'member@ai.co', roles: ['TEAM_MEMBER'] });
    expect(ai.requests.at(-1)!.model).toBe('acme/tools-b:fast');
    expect(ai.requests.at(-1)!.tools!.map((t) => t.name)).toContain('create_user');
  });

  it('returns invalid arguments and unknown tools to the model as errors', async () => {
    ai.next(call('get_project', { projectId: 'nope' }), call('drop_database', {}), say('Sorry.'));
    await as('boss').post('/admin-ai/conversations', { content: 'x' }).expect(201);
    const sent = ai.requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse((m as { content: string }).content));
    expect(sent[0]).toMatchObject({ error: 'Invalid arguments' });
    expect(sent[1].error).toMatch(/Unknown or unavailable tool/);
  });

  it('stops a model that never finishes', async () => {
    for (let i = 0; i < 6; i++) ai.next(call('list_departments', {}));
    const c = (await as('boss').post('/admin-ai/conversations', { content: 'loop' }).expect(201)).body as AdminConversationDetail;
    expect(c.items.at(-1)).toMatchObject({ type: 'message', content: expect.stringMatching(/stopped after 6 steps/) });
  });
});

describe('changes need confirmation', () => {
  let conv: string;
  let actionId: string;

  it('a proposed change writes nothing until confirmed', async () => {
    ai.next(call('update_user', { userId: ids.member, changes: { status: 'DISABLED' } }), say('I prepared it, please confirm.'));
    const c = (await as('boss').post('/admin-ai/conversations', { content: 'Disable the member' }).expect(201)).body as AdminConversationDetail;
    conv = c.id;
    const a = lastAction(c);
    actionId = a.id;
    expect(a).toMatchObject({ tool: 'update_user', status: 'PROPOSED', preview: { title: 'Update member@ai.co <member@ai.co>', lines: ['Status: ACTIVE → DISABLED', 'They will be signed out everywhere.'] } });
    expect(lastToolResult()).toMatchObject({ status: 'awaiting_confirmation', actionId });

    // More conversation does not execute it either.
    ai.next(say('Still waiting for your confirmation.'));
    await as('boss').post(`/admin-ai/conversations/${conv}/messages`, { content: 'ok' }).expect(201);
    expect((await db.user.findUniqueOrThrow({ where: { id: ids.member } })).status).toBe('ACTIVE');
  });

  it('only the proposing admin can confirm or see it', async () => {
    await as('boss2').post(`/admin-ai/actions/${actionId}/confirm`).expect(404);
    await as('outsider').post(`/admin-ai/actions/${actionId}/confirm`).expect(404);
    await as('boss2').get(`/admin-ai/conversations/${conv}`).expect(404);
    await as('member').post(`/admin-ai/actions/${actionId}/confirm`).expect(403);
  });

  it('confirm executes once, through the normal service rules, and is audited', async () => {
    const res = (await as('boss').post(`/admin-ai/actions/${actionId}/confirm`).expect(200)).body;
    expect(lastAction(res.conversation).status).toBe('EXECUTED');
    expect(res.secret).toBeUndefined();
    expect((await db.user.findUniqueOrThrow({ where: { id: ids.member } })).status).toBe('DISABLED');
    await as('boss').post(`/admin-ai/actions/${actionId}/confirm`).expect(409);
    await as('boss').post(`/admin-ai/actions/${actionId}/reject`).expect(409);

    const audit = (await db.auditLog.findMany({ where: { OR: [{ targetId: actionId }, { targetId: ids.member }] }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
    expect(audit).toEqual(['admin_ai.action_proposed', 'user.updated', 'admin_ai.action_executed']);
    // The model learns the outcome on its next turn.
    ai.next(say('Done.'));
    await as('boss').post(`/admin-ai/conversations/${conv}/messages`, { content: 'thanks' }).expect(201);
    expect(ai.requests.at(-1)!.messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('was confirmed by the admin and executed'))).toBe(true);
  });

  it('final states cannot be changed in the database', async () => {
    await expect(db.adminAction.update({ where: { id: actionId }, data: { status: 'PROPOSED' } })).rejects.toThrow(/invalid status change/);
  });

  it('a failure during execution is recorded, not hidden', async () => {
    ai.next(call('update_user', { userId: ids.boss, changes: { status: 'DISABLED' } }), say('Prepared.'));
    const c = (await as('boss').post('/admin-ai/conversations', { content: 'disable me' }).expect(201)).body as AdminConversationDetail;
    const res = (await as('boss').post(`/admin-ai/actions/${lastAction(c).id}/confirm`).expect(200)).body;
    expect(lastAction(res.conversation)).toMatchObject({ status: 'FAILED', error: expect.stringMatching(/cannot .* disable your own account/) });
    expect((await db.user.findUniqueOrThrow({ where: { id: ids.boss } })).status).toBe('ACTIVE');
  });

  it('rejected and expired proposals never execute', async () => {
    ai.next(call('update_user', { userId: ids.pa, changes: { name: 'Renamed' } }), say('Prepared.'), call('update_user', { userId: ids.pa, changes: { name: 'Again' } }), say('Prepared.'));
    const c1 = (await as('boss').post('/admin-ai/conversations', { content: 'rename' }).expect(201)).body as AdminConversationDetail;
    const rejected = (await as('boss').post(`/admin-ai/actions/${lastAction(c1).id}/reject`).expect(200)).body;
    expect(lastAction(rejected.conversation).status).toBe('REJECTED');
    await as('boss').post(`/admin-ai/actions/${lastAction(c1).id}/confirm`).expect(409);

    const c2 = (await as('boss').post('/admin-ai/conversations', { content: 'rename' }).expect(201)).body as AdminConversationDetail;
    await db.adminAction.update({ where: { id: lastAction(c2).id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(lastAction((await as('boss').get(`/admin-ai/conversations/${c2.id}`).expect(200)).body).status).toBe('EXPIRED');
    await as('boss').post(`/admin-ai/actions/${lastAction(c2).id}/confirm`).expect(409);
    expect((await db.user.findUniqueOrThrow({ where: { id: ids.pa } })).name).toBe('pa@ai.co');
  });

  it('create_user shows the temporary password once and never stores or sends it to the model', async () => {
    const design = (await db.department.findFirstOrThrow({ where: { organizationId: org, key: 'design' } })).id;
    ai.next(call('create_user', { email: 'New.Hire@ai.co', name: 'New Hire', roles: ['TEAM_MEMBER'], departmentIds: [design] }), say('Prepared.'));
    const c = (await as('boss').post('/admin-ai/conversations', { content: 'add new hire' }).expect(201)).body as AdminConversationDetail;
    expect(lastAction(c).preview.lines).toContain('Departments: Design');
    const res = (await as('boss').post(`/admin-ai/actions/${lastAction(c).id}/confirm`).expect(200)).body;
    const password = res.secret.value as string;
    expect(password.length).toBeGreaterThanOrEqual(12);
    await login(app, 'new.hire@ai.co', password);

    const stored = JSON.stringify([await db.adminAction.findMany(), await db.adminMessage.findMany(), await db.auditLog.findMany()]);
    expect(stored).not.toContain(password);
    ai.next(say('ok'));
    await as('boss').post(`/admin-ai/conversations/${c.id}/messages`, { content: 'next' }).expect(201);
    expect(JSON.stringify(ai.requests)).not.toContain(password);
  });
});

describe('model test endpoint', () => {
  it('sends a tiny request through the gateway', async () => {
    const m = (await as('boss').get('/models').expect(200)).body[0];
    ai.next(say('OK'));
    expect((await as('boss').post(`/models/${m.id}/test`).expect(200)).body).toEqual({ ok: true, reply: 'OK' });
  });
});

describe('providers', () => {
  it('lists provider status (never credentials) to Super Admins only', async () => {
    await as('pa').get('/models/providers').expect(403);
    const list = (await as('boss').get('/models/providers').expect(200)).body as { id: string; configured: boolean; capabilities: string[] }[];
    expect(list.map((p) => p.id)).toEqual(['huggingface', 'openai', 'anthropic', 'gemini', 'bedrock', 'vertex', 'openai_compatible']);
    expect(JSON.stringify(list)).not.toMatch(/key|token|secret/i);
  });

  it('validates model ids and capabilities against the provider', async () => {
    await as('boss').post('/models', { provider: 'huggingface', modelId: 'no-slash', label: 'x', capabilities: ['CHAT'] }).expect(400);
    await as('boss').post('/models', { provider: 'nope', modelId: 'm', label: 'x', capabilities: ['CHAT'] }).expect(400);
    const bad = await as('boss').post('/models', { provider: 'anthropic', modelId: 'claude-test', label: 'x', capabilities: ['CHAT', 'IMAGE'] }).expect(400);
    expect(JSON.stringify(bad.body)).toContain('Anthropic does not support: IMAGE');
    const m = (await as('boss').post('/models', { provider: 'anthropic', modelId: 'claude-test', label: 'Claude', capabilities: ['CHAT', 'TOOLS', 'VISION'] }).expect(201)).body;
    expect(m.provider).toBe('anthropic');
    await as('boss').patch(`/models/${m.id}`, { capabilities: ['EMBEDDING'] }).expect(400);
  });

  it('routes calls with the model provider', async () => {
    const m = ((await as('boss').get('/models').expect(200)).body as { id: string; modelId: string }[]).find((x) => x.modelId === 'claude-test')!;
    ai.next(say('OK'));
    await as('boss').post(`/models/${m.id}/test`).expect(200);
    expect(ai.requests.at(-1)).toMatchObject({ provider: 'anthropic', model: 'claude-test' });
  });
});
