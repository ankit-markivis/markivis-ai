import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import type { AssetDetail, AssetView, ChatMessageView, ConversationDetail, CreativeJobView } from '@companyai/shared';
import { CreativeService } from '../src/creative/creative.service';
import { seedReferenceData } from '../src/seed';
import { buildApp, call, createUser, login, ORIGIN, resetDb, say, ScriptedGateway, testDb, TINY_PNG } from './helpers';

let db: PrismaClient;
let app: NestExpressApplication;
const ai = new ScriptedGateway();
const ids: Record<string, string> = {};
const cookies: Record<string, string[]> = {};
let org: string;
let project: string;
let otherProject: string;
let imageModel: string;

const http = () => request(app.getHttpServer());
const as = (who: string) => ({
  get: (url: string) => http().get(url).set('Cookie', cookies[who]),
  post: (url: string, body: object = {}) => http().post(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  put: (url: string, body: object) => http().put(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  patch: (url: string, body: object) => http().patch(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  del: (url: string) => http().delete(url).set('Origin', ORIGIN).set('Cookie', cookies[who]),
  upload: (url: string, buf: Buffer, name: string) => http().post(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).attach('file', buf, name),
});
const png = Buffer.from(TINY_PNG, 'base64');

/** Polls a job until it leaves QUEUED/RUNNING. */
async function settle(who: string, jobId: string): Promise<CreativeJobView> {
  for (let i = 0; i < 100; i++) {
    const j = (await as(who).get(`/creative/jobs/${jobId}`).expect(200)).body as CreativeJobView;
    if (j.status !== 'QUEUED' && j.status !== 'RUNNING') return j;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('job did not finish');
}
const generate = async (who: string, body: object = {}) => {
  const res = await as(who).post('/creative/jobs', { projectId: project, prompt: 'A red bicycle on a beach', ...body });
  if (res.status !== 202) throw new Error(`generate: ${res.status} ${JSON.stringify(res.body)}`);
  return settle(who, (res.body as CreativeJobView).id);
};

beforeAll(async () => {
  db = testDb();
  await resetDb(db);
  org = await seedReferenceData(db, 'Studio Co');
  const elsewhere = await seedReferenceData(db, 'Elsewhere');
  const users = { boss: 'SUPER_ADMIN', designer: 'PROJECT_ADMIN', lead: 'PROJECT_ADMIN', stranger: 'PROJECT_ADMIN', member: 'TEAM_MEMBER' } as const;
  for (const [k, role] of Object.entries(users)) ids[k] = (await createUser(db, org, `${k}@studio.co`, role)).id;
  ids.outsider = (await createUser(db, elsewhere, 'outsider@else.co', 'SUPER_ADMIN')).id;
  project = (await db.project.create({ data: { organizationId: org, name: 'Client ABC', kind: 'CLIENT', createdById: ids.boss } })).id;
  otherProject = (await db.project.create({ data: { organizationId: org, name: 'Secret launch', kind: 'INTERNAL', createdById: ids.boss } })).id;
  await db.projectMember.createMany({
    data: [
      { organizationId: org, projectId: project, userId: ids.designer, role: 'MEMBER', addedById: ids.boss },
      { organizationId: org, projectId: project, userId: ids.lead, role: 'ADMIN', addedById: ids.boss },
      { organizationId: org, projectId: project, userId: ids.member, role: 'MEMBER', addedById: ids.boss },
      { organizationId: org, projectId: otherProject, userId: ids.stranger, role: 'MEMBER', addedById: ids.boss },
    ],
  });
  imageModel = (await db.aiModel.create({ data: { organizationId: org, modelId: 'acme/sdxl', label: 'Acme SDXL', capabilities: ['IMAGE'], createdById: ids.boss } })).id;
  app = await buildApp(1000, ai);
  for (const k of [...Object.keys(users), 'outsider']) cookies[k] = await login(app, k === 'outsider' ? 'outsider@else.co' : `${k}@studio.co`);
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

describe('access', () => {
  it('needs creative.use', async () => {
    await as('member').get('/creative/models').expect(403);
    await as('member').post('/creative/jobs', { projectId: project, prompt: 'x y z' }).expect(403);
    expect(((await as('designer').get('/creative/models').expect(200)).body as { id: string }[]).map((m) => m.id)).toEqual([imageModel]);
  });

  it('only projects the user can access (404 otherwise, also across organizations)', async () => {
    await as('stranger').post('/creative/jobs', { projectId: project, prompt: 'A cat' }).expect(404);
    await as('designer').post('/creative/jobs', { projectId: otherProject, prompt: 'A cat' }).expect(404);
    await as('outsider').post('/creative/jobs', { projectId: project, prompt: 'A cat' }).expect(404);
  });
});

describe('generation', () => {
  let assetId: string;

  it('generates through a job, stores the image with attribution, and records usage', async () => {
    const job = await generate('designer', { aspectRatio: '16:9', negativePrompt: 'blurry', seed: 7, title: 'Hero', brand: { guidelines: false } });
    expect(job).toMatchObject({ status: 'SUCCEEDED', kind: 'GENERATE', model: { label: 'Acme SDXL', modelId: 'acme/sdxl' }, error: null });
    expect(ai.images.at(-1)).toMatchObject({ provider: 'huggingface', modelId: 'acme/sdxl', prompt: 'A red bicycle on a beach', width: 1344, height: 768, negativePrompt: 'blurry', seed: 7 });
    const a = (await as('designer').get(`/creative/assets/${job.resultAssetId}`).expect(200)).body as AssetDetail;
    expect(a).toMatchObject({ title: 'Hero', kind: 'GENERATED', mimeType: 'image/png', width: 1, height: 1, version: 1, rootId: a.id, model: { label: 'Acme SDXL', provider: 'huggingface', modelId: 'acme/sdxl' }, createdBy: { id: ids.designer } });
    expect(a.versions).toHaveLength(1);
    assetId = a.id;
    const usage = await db.usageEvent.findFirstOrThrow({ where: { kind: 'IMAGE', userId: ids.designer } });
    expect(usage).toMatchObject({ status: 'SUCCESS', images: 1, projectId: project });
    expect(JSON.stringify(usage)).not.toContain('bicycle');
  });

  it('adds visual brand rules and the campaign brief at run time, and records that it did', async () => {
    const gid = (await as('lead').post('/guidelines', { scope: 'PROJECT', projectId: project, title: 'ABC brand' }).expect(201)).body.id;
    await as('lead')
      .put(`/guidelines/${gid}/draft`, {
        rules: [
          { section: 'Colour', strength: 'STRICT', statement: 'Use the teal palette #0FA3A3 and white.' },
          { section: 'Legal', strength: 'STRICT', statement: 'Never promise returns.' },
        ],
      })
      .expect(200);
    await as('boss').post(`/guidelines/${gid}/draft/publish`).expect(200);
    const job = await generate('designer', { brand: { guidelines: true, campaign: 'Spring sale for students' } });
    const prompt = ai.images.at(-1)!.prompt;
    expect(prompt).toContain('A red bicycle on a beach');
    expect(prompt).toContain('Brand guidelines: Use the teal palette #0FA3A3 and white.');
    expect(prompt).toContain('Campaign: Spring sale for students.');
    expect(prompt).not.toContain('Never promise returns'); // not a visual rule
    const a = (await as('designer').get(`/creative/assets/${job.resultAssetId}`).expect(200)).body as AssetView;
    expect(a.prompt).toBe('A red bicycle on a beach');
    expect(a.params).toMatchObject({ brandApplied: true, guidelineVersions: ['ABC brand v1'], campaign: 'Spring sale for students' });
  });

  it('a provider failure ends the job as FAILED with a message and a FAILED usage row', async () => {
    ai.imageFails = true;
    const job = await generate('designer');
    ai.imageFails = false;
    expect(job).toMatchObject({ status: 'FAILED', resultAssetId: null, error: 'The image could not be generated' });
    expect(await db.usageEvent.count({ where: { kind: 'IMAGE', status: 'FAILED' } })).toBe(1);
  });

  it('cancels a running job without creating an asset', async () => {
    ai.imageDelayMs = 300;
    const started = (await as('designer').post('/creative/jobs', { projectId: project, prompt: 'Slow one' }).expect(202)).body as CreativeJobView;
    await as('lead').post(`/creative/jobs/${started.id}/cancel`).expect(404); // only the owner
    expect((await as('designer').post(`/creative/jobs/${started.id}/cancel`).expect(200)).body.status).toBe('CANCELLED');
    await new Promise((r) => setTimeout(r, 400));
    ai.imageDelayMs = 0;
    expect((await settle('designer', started.id)).resultAssetId).toBeNull();
  });

  it('limits images in progress per user and enforces image quotas', async () => {
    ai.imageDelayMs = 300;
    const a = await as('designer').post('/creative/jobs', { projectId: project, prompt: 'One' }).expect(202);
    const b = await as('designer').post('/creative/jobs', { projectId: project, prompt: 'Two' }).expect(202);
    await as('designer').post('/creative/jobs', { projectId: project, prompt: 'Three' }).expect(409);
    ai.imageDelayMs = 0;
    await settle('designer', a.body.id);
    await settle('designer', b.body.id);
    await db.usageLimit.create({ data: { organizationId: org, scope: 'USER', targetId: ids.designer, metric: 'IMAGES', period: 'DAY', amount: 1, createdById: ids.boss } });
    const res = await as('designer').post('/creative/jobs', { projectId: project, prompt: 'Four' }).expect(429);
    expect(res.body.message).toMatch(/daily image limit/);
    await db.usageLimit.deleteMany({});
  });

  it('edits and variations are new versions; the original is untouched and was sent as the source', async () => {
    const before = await db.creativeAsset.findUniqueOrThrow({ where: { id: assetId } });
    await as('designer').post(`/creative/assets/${assetId}/edits`, { kind: 'EDIT' }).expect(400); // an edit needs a prompt
    const edit = await settle('designer', (await as('designer').post(`/creative/assets/${assetId}/edits`, { kind: 'EDIT', prompt: 'Make it blue', strength: 0.4, brand: { guidelines: false } }).expect(202)).body.id);
    expect(ai.images.at(-1)).toMatchObject({ prompt: 'Make it blue', strength: 0.4, source: { mimeType: 'image/png' } });
    const variation = await settle('designer', (await as('designer').post(`/creative/assets/${assetId}/edits`, { kind: 'VARIATION', brand: { guidelines: false } }).expect(202)).body.id);
    expect(ai.images.at(-1)!.prompt).toBe('A red bicycle on a beach'); // variations reuse the source prompt
    const v2 = (await as('designer').get(`/creative/assets/${edit.resultAssetId}`).expect(200)).body as AssetDetail;
    expect(v2).toMatchObject({ kind: 'EDITED', parentId: assetId, rootId: assetId, version: 2, title: 'Hero' });
    expect(v2.versions.map((v) => v.version)).toEqual([1, 2, 3]);
    expect((await db.creativeAsset.findUniqueOrThrow({ where: { id: variation.resultAssetId! } })).version).toBe(3);
    expect(await db.creativeAsset.findUniqueOrThrow({ where: { id: assetId } })).toEqual(before);
  });

  it('recovers jobs interrupted by a restart', async () => {
    const stuck = await db.creativeJob.create({ data: { organizationId: org, projectId: project, userId: ids.designer, kind: 'GENERATE', status: 'RUNNING', prompt: 'x' } });
    await app.get(CreativeService).onModuleInit();
    expect(await db.creativeJob.findUniqueOrThrow({ where: { id: stuck.id } })).toMatchObject({ status: 'FAILED', error: 'Interrupted by a server restart. Please try again.' });
  });
});

describe('library', () => {
  let uploaded: AssetView;

  it('uploads real images only (content is checked, not the name)', async () => {
    uploaded = (await as('designer').upload(`/projects/${project}/creative/assets`, png, 'logo-ref.png').expect(201)).body as AssetView;
    expect(uploaded).toMatchObject({ kind: 'UPLOAD', title: 'logo-ref', width: 1, height: 1, model: null });
    await as('designer').upload(`/projects/${project}/creative/assets`, Buffer.from('<svg onload=alert(1)>'), 'evil.png').expect(415);
    await as('stranger').upload(`/projects/${project}/creative/assets`, png, 'x.png').expect(404);
  });

  it('serves the file inline or as a download, only to people who can see the project', async () => {
    const inline = await as('member').get(`/creative/assets/${uploaded.id}/file`).expect(403); // no creative.use
    expect(inline.headers['content-type']).toMatch(/json/);
    const res = await as('lead').get(`/creative/assets/${uploaded.id}/file`).expect(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['content-disposition']).toMatch(/^inline/);
    expect((await as('lead').get(`/creative/assets/${uploaded.id}/file?download=1`).expect(200)).headers['content-disposition']).toMatch(/^attachment; filename="logo-ref.png"/);
    await as('stranger').get(`/creative/assets/${uploaded.id}/file`).expect(404);
    await as('stranger').get(`/creative/assets/${uploaded.id}`).expect(404);
    await as('outsider').get(`/creative/assets/${uploaded.id}`).expect(404);
  });

  it('lists, searches and filters only accessible projects', async () => {
    const all = (await as('designer').get('/creative/assets').expect(200)).body.items as AssetView[];
    expect(all.length).toBeGreaterThan(3);
    expect((await as('stranger').get('/creative/assets').expect(200)).body.items).toEqual([]);
    await as('stranger').get(`/creative/assets?projectId=${project}`).expect(404);
    const found = (await as('designer').get('/creative/assets?q=bicycles').expect(200)).body.items as AssetView[];
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((a) => a.prompt?.includes('bicycle'))).toBe(true);
    expect(((await as('designer').get('/creative/assets?kind=UPLOAD').expect(200)).body.items as AssetView[]).map((a) => a.id)).toEqual([uploaded.id]);
  });

  it('creator or project admin can retag, archive and delete; others cannot', async () => {
    const mine = (await as('designer').get('/creative/assets?kind=GENERATED').expect(200)).body.items[0] as AssetView;
    await as('boss').patch(`/creative/assets/${mine.id}`, { tags: ['Hero', 'spring'] }).expect(200); // projects.manage
    await db.userRole.deleteMany({ where: { userId: ids.lead } });
    // lead is still project ADMIN through membership but lost creative.use with the role: 403 before anything else.
    await as('lead').patch(`/creative/assets/${mine.id}`, { archived: true }).expect(403);
    const pa = await db.role.findUniqueOrThrow({ where: { key: 'PROJECT_ADMIN' } });
    await db.userRole.create({ data: { userId: ids.lead, roleId: pa.id } });
    cookies.lead = await login(app, 'lead@studio.co');
    expect((await as('lead').patch(`/creative/assets/${mine.id}`, { archived: true }).expect(200)).body).toMatchObject({ archived: true, tags: ['hero', 'spring'] });
    expect(((await as('designer').get('/creative/assets?tag=spring').expect(200)).body.items as AssetView[]).map((a) => a.id)).toEqual([]);
    expect(((await as('designer').get('/creative/assets?tag=spring&archived=true').expect(200)).body.items as AssetView[]).map((a) => a.id)).toEqual([mine.id]);
    // A plain project member who did not create it cannot change it.
    await db.userRole.create({ data: { userId: ids.member, roleId: pa.id } });
    cookies.member = await login(app, 'member@studio.co');
    await as('member').patch(`/creative/assets/${mine.id}`, { title: 'Mine now' }).expect(403);
    await as('member').del(`/creative/assets/${mine.id}`).expect(403);
    await as('designer').del(`/creative/assets/${uploaded.id}`).expect(204);
    await as('designer').get(`/creative/assets/${uploaded.id}`).expect(404);
    expect(await db.auditLog.count({ where: { action: 'creative.asset_deleted', targetId: uploaded.id } })).toBe(1);
  });
});

describe('AI creative review', () => {
  it('needs a vision model, sends the image with fenced guidelines, and stores structured feedback with a disclaimer', async () => {
    const asset = (await as('designer').get('/creative/assets?kind=GENERATED&archived=false').expect(200)).body.items[0] as AssetView;
    await as('designer').post(`/creative/assets/${asset.id}/review`).expect(400);
    await db.aiModel.create({ data: { organizationId: org, provider: 'anthropic', modelId: 'claude-test', label: 'Claude', capabilities: ['CHAT', 'VISION'], createdById: ids.boss } });
    ai.next(say('Here you go: {"summary":"Clean and on brand.","scores":{"brandAlignment":4,"clarity":5,"composition":3.6,"textLegibility":4},"strengths":["Teal used well"],"issues":[{"severity":"medium","note":"Logo is small"}],"suggestions":["Enlarge the logo"]}'));
    const r = (await as('designer').post(`/creative/assets/${asset.id}/review`).expect(200)).body as AssetDetail;
    expect(r.review).toMatchObject({ summary: 'Clean and on brand.', scores: { composition: 4 }, issues: [{ severity: 'medium' }], model: 'Claude' });
    expect(r.review!.disclaimer).toMatch(/not a legal, accessibility, trademark or compliance review/);
    const sent = ai.requests.at(-1)!;
    expect(sent.provider).toBe('anthropic');
    const user = sent.messages[1] as { content: { type: string; text?: string }[] };
    expect(user.content[0].text).toMatch(/^<brand_guidelines>\n[\s\S]*teal palette[\s\S]*<\/brand_guidelines>/);
    expect(user.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(await db.usageEvent.count({ where: { kind: 'REVIEW', status: 'SUCCESS' } })).toBe(1);

    ai.next(say('I think it looks nice!'));
    await as('designer').post(`/creative/assets/${asset.id}/review`).expect(502);
  });
});

describe('agent image tool in chat', () => {
  let agent: string;
  const sendChat = (who: string, conv: string, content: string) => as(who).post(`/chat/conversations/${conv}/messages`, { content }).buffer(true);
  const lastAssistant = async (who: string, conv: string) => ((await as(who).get(`/chat/conversations/${conv}`).expect(200)).body as ConversationDetail).messages.at(-1)!;

  beforeAll(async () => {
    const chatModel = (await db.aiModel.create({ data: { organizationId: org, modelId: 'acme/tools', label: 'Tools', capabilities: ['CHAT', 'TOOLS'], isChatDefault: true, createdById: ids.boss } })).id;
    agent = (
      await as('designer')
        .post('/agents', { name: 'Poster bot', instructions: 'You design posters for the team.', tools: ['image_generation'], modelId: chatModel })
        .expect(201)
    ).body.id;
  });

  it('the agent only proposes; nothing is generated until the user approves', async () => {
    const conv = (await as('designer').post('/chat/conversations', { projectId: project, agentId: agent }).expect(201)).body.id as string;
    const before = ai.images.length;
    ai.next((req) => {
      expect(req.tools?.map((t) => t.name)).toEqual(['generate_image']);
      return { content: 'Here is my idea.', toolCalls: call('generate_image', { prompt: 'A teal poster for the spring sale', aspectRatio: '3:4' })().toolCalls };
    });
    expect((await sendChat('designer', conv, 'Make me a poster')).status).toBe(200);
    const m = await lastAssistant('designer', conv);
    expect(m).toMatchObject({ content: 'Here is my idea.', proposal: { tool: 'generate_image', prompt: 'A teal poster for the spring sale', aspectRatio: '3:4', status: 'PENDING', jobId: null } });
    expect(ai.images.length).toBe(before);

    await as('lead').post(`/chat/conversations/${conv}/messages/${m.id}/proposal`, { decision: 'approve' }).expect(404); // not their chat
    const approved = (await as('designer').post(`/chat/conversations/${conv}/messages/${m.id}/proposal`, { decision: 'approve' }).expect(200)).body as ChatMessageView;
    expect(approved.proposal).toMatchObject({ status: 'APPROVED' });
    await as('designer').post(`/chat/conversations/${conv}/messages/${m.id}/proposal`, { decision: 'reject' }).expect(409);
    const job = await settle('designer', approved.proposal!.jobId!);
    expect(job.status).toBe('SUCCEEDED');
    expect(ai.images.at(-1)).toMatchObject({ width: 896, height: 1152 });
    expect(await db.creativeJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ userId: ids.designer, agentId: agent });
  });

  it('rejecting runs nothing; chats without a project get no image tool', async () => {
    const conv = (await as('designer').post('/chat/conversations', { projectId: project, agentId: agent }).expect(201)).body.id as string;
    ai.next(call('generate_image', { prompt: 'Another poster' }));
    await sendChat('designer', conv, 'Another one');
    const m = await lastAssistant('designer', conv);
    const before = ai.images.length;
    expect((await as('designer').post(`/chat/conversations/${conv}/messages/${m.id}/proposal`, { decision: 'reject' }).expect(200)).body.proposal.status).toBe('REJECTED');
    expect(ai.images.length).toBe(before);

    const plain = (await as('designer').post('/chat/conversations', { agentId: agent }).expect(201)).body.id as string;
    ai.next(say('Images need a project chat.'));
    await sendChat('designer', plain, 'Make me a poster');
    expect(ai.requests.at(-1)!.tools).toBeUndefined();
  });
});
