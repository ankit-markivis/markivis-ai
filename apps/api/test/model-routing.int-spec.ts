import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import type { ConversationDetail } from '@companyai/shared';
import { seedReferenceData } from '../src/seed';
import { buildApp, createUser, login, ORIGIN, resetDb, say, ScriptedGateway, testDb } from './helpers';

let db: PrismaClient;
let app: NestExpressApplication;
const ai = new ScriptedGateway();
const ids: Record<string, string> = {};
const cookies: Record<string, string[]> = {};
const model: Record<string, string> = {};
let org: string;
let project: string;

const as = (who: string) => ({
  get: (url: string) => request(app.getHttpServer()).get(url).set('Cookie', cookies[who]),
  post: (url: string, body: object = {}) => request(app.getHttpServer()).post(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  patch: (url: string, body: object) => request(app.getHttpServer()).patch(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
});
const send = (who: string, id: string, content: string) =>
  as(who).post(`/chat/conversations/${id}/messages`, { content }).buffer(true).parse((r, cb) => {
    let s = '';
    r.on('data', (c: Buffer) => (s += c.toString()));
    r.on('end', () => cb(null, s));
  });
const newChat = async (who: string, body: object = {}) => (await as(who).post('/chat/conversations', body).expect(201)).body as ConversationDetail;
/** Sends one message and returns which provider model id answered, and the reason recorded on the answer. */
const ask = async (who: string, chatId: string, text: string) => {
  ai.next(say('ok'));
  const res = await send(who, chatId, text);
  expect(res.status).toBe(200);
  const detail = (await as(who).get(`/chat/conversations/${chatId}`).expect(200)).body as ConversationDetail;
  const answer = detail.messages.filter((m) => m.role === 'assistant').at(-1)!;
  expect(ai.requests.at(-1)!.model).toBe(answer.model);
  return { model: answer.model, reason: answer.routeReason };
};
const mk = async (key: string, body: object) => (model[key] = (await as('boss').post('/models', body).expect(201)).body.id);

beforeAll(async () => {
  db = testDb();
  await resetDb(db);
  org = await seedReferenceData(db, 'Router Co');
  const other = await seedReferenceData(db, 'Elsewhere');
  const users = { boss: 'SUPER_ADMIN', padmin: 'PROJECT_ADMIN', member: 'TEAM_MEMBER' } as const;
  for (const [k, role] of Object.entries(users)) ids[k] = (await createUser(db, org, `${k}@router.co`, role)).id;
  ids.outsider = (await createUser(db, other, 'outsider@else.co', 'SUPER_ADMIN')).id;
  project = (await db.project.create({ data: { organizationId: org, name: 'Client ABC', kind: 'CLIENT', clientName: 'ABC Ltd', createdById: ids.boss } })).id;
  await db.projectMember.createMany({
    data: [
      { organizationId: org, projectId: project, userId: ids.padmin, role: 'ADMIN', addedById: ids.boss },
      { organizationId: org, projectId: project, userId: ids.member, role: 'MEMBER', addedById: ids.boss },
    ],
  });
  app = await buildApp(1000, ai);
  for (const k of [...Object.keys(users), 'outsider']) cookies[k] = await login(app, k === 'outsider' ? 'outsider@else.co' : `${k}@router.co`);
  await mk('std', { modelId: 'acme/std', label: 'Standard', capabilities: ['CHAT'] });
  await mk('fast', { modelId: 'acme/fast', label: 'Fast', capabilities: ['CHAT'], tier: 'LIGHT' });
  await mk('big', { modelId: 'acme/big', label: 'Big', capabilities: ['CHAT'], tier: 'ADVANCED' });
  await as('boss').patch(`/models/${model.std}`, { isChatDefault: true }).expect(200);
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

const SHORT = 'What is our refund policy?';
const MEDIUM = 'Please summarise the main differences between the two proposals we discussed. '.repeat(4); // > 200 chars
const LONG = 'Review this brief carefully and list every risk. '.repeat(40); // > 1500 chars

describe('rule-based routing when nobody picked a model', () => {
  it('short -> the LIGHT model, medium -> the default, very long -> the ADVANCED model, with the reason recorded', async () => {
    const chat = await newChat('boss');
    expect(await ask('boss', chat.id, SHORT)).toEqual({ model: 'acme/fast', reason: 'short' });
    expect(await ask('boss', chat.id, MEDIUM)).toEqual({ model: 'acme/std', reason: 'default' });
    expect(await ask('boss', chat.id, LONG)).toEqual({ model: 'acme/big', reason: 'long' });
  });

  it('a model the user picked always wins, and says so', async () => {
    const chat = await newChat('boss', { modelId: model.big });
    expect(await ask('boss', chat.id, SHORT)).toEqual({ model: 'acme/big', reason: 'chosen' });
  });

  it('tiers are admin-only settings and are validated', async () => {
    await as('member').patch(`/models/${model.fast}`, { tier: 'ADVANCED' }).expect(403);
    await as('boss').patch(`/models/${model.fast}`, { tier: 'TURBO' }).expect(400);
    expect((await as('boss').get('/models').expect(200)).body.find((m: { id: string }) => m.id === model.fast).tier).toBe('LIGHT');
  });

  it('with no tiers set, everything goes to the default exactly as before', async () => {
    await db.aiModel.updateMany({ where: { organizationId: org }, data: { tier: 'STANDARD' } });
    try {
      const chat = await newChat('boss');
      for (const text of [SHORT, MEDIUM, LONG]) expect(await ask('boss', chat.id, text)).toEqual({ model: 'acme/std', reason: 'default' });
    } finally {
      await db.aiModel.update({ where: { id: model.fast }, data: { tier: 'LIGHT' } });
      await db.aiModel.update({ where: { id: model.big }, data: { tier: 'ADVANCED' } });
    }
  });
});

describe('per-project approved models', () => {
  it('only organization project managers can change the list, and it must hold registered models', async () => {
    await as('padmin').patch(`/projects/${project}`, { allowedModelIds: [model.std] }).expect(403);
    await as('member').patch(`/projects/${project}`, { allowedModelIds: [model.std] }).expect(403);
    await as('boss').patch(`/projects/${project}`, { allowedModelIds: ['0198a3f2-0000-7000-8000-000000000000'] }).expect(400);
    await as('boss').patch(`/projects/${project}`, { allowedModelIds: ['not-a-uuid'] }).expect(400);
    // A model from another organization is not "registered" here.
    const foreign = await db.aiModel.create({ data: { organizationId: (await db.organization.findFirstOrThrow({ where: { name: 'Elsewhere' } })).id, modelId: 'x/y', label: 'X', capabilities: ['CHAT'], createdById: ids.outsider } });
    await as('boss').patch(`/projects/${project}`, { allowedModelIds: [foreign.id] }).expect(400);
    await as('padmin').patch(`/projects/${project}`, { name: 'Client ABC (renamed)' }).expect(200); // other edits still work for project admins
    const res = await as('boss').patch(`/projects/${project}`, { allowedModelIds: [model.std, model.big, model.std] }).expect(200);
    expect(res.body.allowedModelIds.sort()).toEqual([model.big, model.std].sort());
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'project.updated' }, orderBy: { createdAt: 'desc' } });
    expect(JSON.stringify(audit.detail)).toContain('allowedModelIds');
  });

  it('project managers can list the models to approve; others cannot', async () => {
    const reg = (await as('boss').get('/projects/model-registry').expect(200)).body as { id: string; label: string }[];
    expect(reg.map((m) => m.id)).toEqual(expect.arrayContaining([model.std, model.fast, model.big]));
    await as('padmin').get('/projects/model-registry').expect(403);
    await as('member').get('/projects/model-registry').expect(403);
  });

  it('the project chat model list shows only approved models; chats outside projects are unaffected', async () => {
    const inProject = (await as('member').get(`/chat/models?projectId=${project}`).expect(200)).body as { id: string }[];
    expect(inProject.map((m) => m.id).sort()).toEqual([model.big, model.std].sort());
    expect(((await as('member').get('/chat/models').expect(200)).body as unknown[]).length).toBe(3);
    await as('outsider').get(`/chat/models?projectId=${project}`).expect(404);
  });

  it('refuses a model the project has not approved, when creating or switching a chat', async () => {
    await as('member').post('/chat/conversations', { projectId: project, modelId: model.fast }).expect(400);
    const chat = await newChat('member', { projectId: project });
    await as('member').patch(`/chat/conversations/${chat.id}`, { modelId: model.fast }).expect(400);
    await as('member').patch(`/chat/conversations/${chat.id}`, { modelId: model.big }).expect(200);
  });

  it('automatic routing stays inside the approved list: a short question does not reach the unapproved LIGHT model', async () => {
    const chat = await newChat('member', { projectId: project });
    expect(await ask('member', chat.id, SHORT)).toEqual({ model: 'acme/std', reason: 'default' });
    expect(await ask('member', chat.id, LONG)).toEqual({ model: 'acme/big', reason: 'long' });
  });

  it('a conversation whose model was later un-approved falls back to an approved one instead of leaking data to it', async () => {
    await as('boss').patch(`/projects/${project}`, { allowedModelIds: [] }).expect(200);
    const chat = await newChat('member', { projectId: project, modelId: model.fast });
    await as('boss').patch(`/projects/${project}`, { allowedModelIds: [model.std] }).expect(200);
    expect(await ask('member', chat.id, SHORT)).toEqual({ model: 'acme/std', reason: 'default' });
    expect(ai.requests.some((r) => r.model === 'acme/fast' && r.messages.some((m) => typeof m.content === 'string' && m.content.includes('Client ABC')))).toBe(false);
  });

  it('if nothing approved is usable by the caller, it says so instead of using another model', async () => {
    await db.aiModel.update({ where: { id: model.std }, data: { enabled: false } });
    try {
      const chat = await newChat('boss').catch(() => null); // unrestricted chats still work
      expect(chat).not.toBeNull();
      const res = await as('member').post('/chat/conversations', { projectId: project });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/approved for this project/);
    } finally {
      await db.aiModel.update({ where: { id: model.std }, data: { enabled: true } });
    }
  });

  it('clearing the list lifts the restriction', async () => {
    await as('boss').patch(`/projects/${project}`, { allowedModelIds: [] }).expect(200);
    const chat = await newChat('member', { projectId: project });
    expect(await ask('member', chat.id, SHORT)).toEqual({ model: 'acme/fast', reason: 'short' });
  });
});

describe('approved models also apply to image models', () => {
  it('generation and the creative model list respect the project list', async () => {
    const a = await mk('imgA', { modelId: 'acme/image-a', label: 'Image A', capabilities: ['IMAGE'] });
    const b = await mk('imgB', { modelId: 'acme/image-b', label: 'Image B', capabilities: ['IMAGE'] });
    await as('boss').patch(`/projects/${project}`, { allowedModelIds: [a] }).expect(200);
    const list = (await as('padmin').get(`/creative/models?projectId=${project}`).expect(200)).body as { id: string }[];
    expect(list.map((m) => m.id)).toEqual([a]);
    expect(((await as('padmin').get('/creative/models').expect(200)).body as unknown[]).length).toBe(2);
    const body = { projectId: project, prompt: 'A red bicycle on a beach', aspectRatio: '1:1', brand: { guidelines: false } };
    await as('padmin').post('/creative/jobs', { ...body, modelId: b }).expect(400);
    await as('padmin').post('/creative/jobs', { ...body, modelId: a }).expect(202);
    await as('padmin').post('/creative/jobs', body).expect(202); // no model named: the approved one is used
    await as('boss').patch(`/projects/${project}`, { allowedModelIds: [] }).expect(200);
  });
});
