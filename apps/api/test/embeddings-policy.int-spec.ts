import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import type { DocumentSearchHit } from '@companyai/shared';
import { DocumentSearch } from '../src/documents/document-search';
import { seedReferenceData } from '../src/seed';
import { buildApp, createUser, login, ORIGIN, resetDb, ScriptedGateway, testDb } from './helpers';

let db: PrismaClient;
let app: NestExpressApplication;
const ai = new ScriptedGateway();
const ids: Record<string, string> = {};
const cookies: Record<string, string[]> = {};
const model: Record<string, string> = {};
let org: string;
let OPEN: string;
let SENSITIVE: string;

const as = (who: string) => ({
  get: (url: string) => request(app.getHttpServer()).get(url).set('Cookie', cookies[who]),
  post: (url: string, body: object = {}) => request(app.getHttpServer()).post(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  patch: (url: string, body: object) => request(app.getHttpServer()).patch(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  upload: (projectId: string, name: string, text: string) =>
    request(app.getHttpServer()).post(`/projects/${projectId}/documents`).set('Origin', ORIGIN).set('Cookie', cookies[who]).attach('file', Buffer.from(text), name),
});
const search = async (projectId: string, q: string) => (await as('alice').get(`/projects/${projectId}/documents/search?q=${encodeURIComponent(q)}`).expect(200)).body as DocumentSearchHit[];
const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100 && !(await check()); i++) await new Promise((r) => setTimeout(r, 50));
};
const mk = async (key: string, body: object) => (model[key] = (await as('boss').post('/models', body).expect(201)).body.id);
const pending = async () => ((await as('boss').get('/admin/system').expect(200)).body as { documents: { chunksWithoutEmbedding: number } }).documents.chunksWithoutEmbedding;
const chunkModels = async (projectId: string) => (await db.documentChunk.findMany({ where: { projectId } })).map((c) => c.embeddingModel);
const approve = (ids: string[]) => as('boss').patch(`/projects/${SENSITIVE}`, { allowedModelIds: ids }).expect(200);
/** Every provider model id that has been sent this text, as an input to an embedding call. */
const sentTo = (text: string) => [...new Set(ai.embeddedBy.filter((c) => c.inputs.some((i) => i.includes(text))).map((c) => c.model))];

const OPEN_TEXT = 'Public launch calendar for the harbour festival';
const SECRET_TEXT = 'Confidential acquisition of Marlowe Industries valuation';

beforeAll(async () => {
  db = testDb();
  await resetDb(db);
  org = await seedReferenceData(db, 'Embed Co');
  for (const [k, role] of Object.entries({ boss: 'SUPER_ADMIN', alice: 'TEAM_MEMBER' })) ids[k] = (await createUser(db, org, `${k}@embed.co`, role)).id;
  const project = (name: string) => db.project.create({ data: { organizationId: org, name, kind: 'INTERNAL', createdById: ids.boss } }).then((p) => p.id);
  OPEN = await project('Open work');
  SENSITIVE = await project('Sensitive deal');
  await db.projectMember.createMany({
    data: [OPEN, SENSITIVE].map((projectId) => ({ organizationId: org, projectId, userId: ids.alice, role: 'MEMBER' as const, addedById: ids.boss })),
  });
  app = await buildApp(1000, ai);
  for (const k of ['boss', 'alice']) cookies[k] = await login(app, `${k}@embed.co`);
  await mk('chat', { modelId: 'acme/chat', label: 'Chat', capabilities: ['CHAT'] });
  await mk('e1', { modelId: 'acme/embed-1', label: 'Embed 1', capabilities: ['EMBEDDING'] }); // the oldest embedding model
  await mk('e2', { modelId: 'acme/embed-2', label: 'Embed 2', capabilities: ['EMBEDDING'] });
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

describe('embeddings follow the project approved models', () => {
  it('with no restriction every project uses the oldest embedding model, as before', async () => {
    await as('alice').upload(OPEN, 'calendar.txt', OPEN_TEXT).expect(201);
    await as('alice').upload(SENSITIVE, 'deal.txt', SECRET_TEXT).expect(201);
    await until(async () => (await db.documentChunk.count({ where: { embeddingModel: null } })) === 0);
    expect(await chunkModels(OPEN)).toEqual(['acme/embed-1']);
    expect(await chunkModels(SENSITIVE)).toEqual(['acme/embed-1']);
  });

  it('approving only another embedding model re-embeds that project with it, and sends its text and queries only there', async () => {
    ai.embeddedBy.length = 0;
    await approve([model.e2, model.chat]);
    const hits = await search(SENSITIVE, 'acquisition Marlowe valuation'); // also starts the backfill
    await until(async () => (await chunkModels(SENSITIVE)).every((m) => m === 'acme/embed-2'));
    expect(await chunkModels(SENSITIVE)).toEqual(['acme/embed-2']);
    expect(await chunkModels(OPEN)).toEqual(['acme/embed-1']); // other projects are untouched
    expect(sentTo(SECRET_TEXT)).toEqual(['acme/embed-2']);
    expect(sentTo('acquisition Marlowe valuation')).toEqual(['acme/embed-2']); // the query too
    expect(hits.length).toBe(1);
    expect((await search(SENSITIVE, 'acquisition Marlowe valuation'))[0]).toMatchObject({ match: 'both' }); // semantic search works with the approved model
  });

  it('a search over several projects sends the query only to the models of those projects', async () => {
    ai.embeddedBy.length = 0;
    const hits = await app.get(DocumentSearch).search(org, [OPEN, SENSITIVE], 'calendar acquisition');
    expect(hits.map((h) => h.title).sort()).toEqual(['calendar.txt', 'deal.txt']);
    expect(sentTo('calendar acquisition').sort()).toEqual(['acme/embed-1', 'acme/embed-2']);
    expect(Object.keys(hits[0]).sort()).toEqual(['chunkId', 'content', 'documentId', 'location', 'match', 'title']); // no internal score leaks out
  });

  it('a project that approves no embedding model is never embedded: its text goes nowhere, keyword search still works', async () => {
    await approve([model.chat]);
    ai.embeddedBy.length = 0;
    await as('alice').upload(SENSITIVE, 'deal-2.txt', 'Second memo: Marlowe Industries integration plan').expect(201);
    const hits = await search(SENSITIVE, 'Marlowe integration');
    await new Promise((r) => setTimeout(r, 400)); // give a (wrongly) started backfill time to run
    expect(sentTo('Marlowe')).toEqual([]);
    expect(sentTo('integration')).toEqual([]);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.match === 'keyword')).toBe(true);
    expect(await db.documentChunk.count({ where: { projectId: SENSITIVE, embeddingModel: null } })).toBe(1); // the new, never-embedded file
    expect(sentTo(OPEN_TEXT)).toEqual([]); // and the open project did not need re-embedding
    expect(await pending()).toBe(0); // on purpose, so not a backlog on the health page
  });

  it('clearing the restriction lets the project use the oldest model again', async () => {
    await approve([]);
    await search(SENSITIVE, 'Marlowe');
    await until(async () => (await chunkModels(SENSITIVE)).every((m) => m === 'acme/embed-1'));
    expect(await chunkModels(SENSITIVE)).toEqual(['acme/embed-1', 'acme/embed-1']);
  });

  it('a disabled approved embedding model is not used either', async () => {
    await approve([model.e2]);
    await db.aiModel.update({ where: { id: model.e2 }, data: { enabled: false } });
    ai.embeddedBy.length = 0;
    await db.documentChunk.updateMany({ where: { projectId: SENSITIVE }, data: { embeddingModel: null } });
    await search(SENSITIVE, 'Marlowe');
    await new Promise((r) => setTimeout(r, 400));
    expect(sentTo('Marlowe')).toEqual([]);
    expect(await pending()).toBe(0);
    await db.aiModel.update({ where: { id: model.e2 }, data: { enabled: true } });
  });

  it('the health page still counts a real backlog: unrestricted projects, and restricted ones that approve a usable embedding model', async () => {
    await approve([]);
    await db.documentChunk.updateMany({ where: { projectId: SENSITIVE }, data: { embeddingModel: null } });
    expect(await pending()).toBe(2);
    await approve([model.e2]); // enabled again, so these chunks are waiting for it
    await db.documentChunk.updateMany({ where: { projectId: SENSITIVE }, data: { embeddingModel: null } });
    expect(await pending()).toBe(2);
  });
});
