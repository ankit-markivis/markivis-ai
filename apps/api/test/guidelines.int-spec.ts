import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import type { RuleInput } from '@companyai/shared';
import { seedReferenceData } from '../src/seed';
import { buildApp, createUser, login, ORIGIN, resetDb, testDb } from './helpers';

let db: PrismaClient;
let app: NestExpressApplication;
const ids: Record<string, string> = {};
const cookies: Record<string, string[]> = {};
let org: string;
let projectP: string;
let projectQ: string;
let design: string;
let marketing: string;
let company: string; // GLOBAL guideline id
let projectG: string; // PROJECT guideline for P

const http = () => request(app.getHttpServer());
const as = (who: string) => ({
  get: (url: string) => http().get(url).set('Cookie', cookies[who]),
  post: (url: string, body: object = {}) => http().post(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  put: (url: string, body: object) => http().put(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  del: (url: string) => http().delete(url).set('Origin', ORIGIN).set('Cookie', cookies[who]),
});
const brand = (value: string, strength: RuleInput['strength'] = 'STRICT') => ({ section: 'Brand', topic: 'brand.color.primary', value, strength, statement: `Primary colour is ${value}` });
const freeText = { section: 'Tone', strength: 'PREFERENCE', statement: 'Write in plain English' };

beforeAll(async () => {
  db = testDb();
  await resetDb(db);
  org = await seedReferenceData(db, 'Guide Co');
  const other = await seedReferenceData(db, 'Elsewhere');
  const users = { boss: 'SUPER_ADMIN', pa: 'PROJECT_ADMIN', member: 'TEAM_MEMBER', stranger: 'TEAM_MEMBER' } as const;
  for (const [k, role] of Object.entries(users)) ids[k] = (await createUser(db, org, `${k}@guide.co`, role)).id;
  ids.outsider = (await createUser(db, other, 'outsider@else.co', 'SUPER_ADMIN')).id;
  design = (await db.department.findFirstOrThrow({ where: { organizationId: org, key: 'design' } })).id;
  marketing = (await db.department.findFirstOrThrow({ where: { organizationId: org, key: 'marketing' } })).id;
  projectP = (await db.project.create({ data: { organizationId: org, name: 'P', kind: 'INTERNAL', createdById: ids.boss } })).id;
  await db.projectDepartment.create({ data: { organizationId: org, projectId: projectP, departmentId: design } });
  projectQ = (await db.project.create({ data: { organizationId: org, name: 'Q', kind: 'INTERNAL', createdById: ids.boss } })).id;
  await db.projectMember.createMany({
    data: [
      { organizationId: org, projectId: projectP, userId: ids.pa, role: 'ADMIN', addedById: ids.boss },
      { organizationId: org, projectId: projectP, userId: ids.member, role: 'MEMBER', addedById: ids.boss },
    ],
  });
  app = await buildApp();
  for (const k of [...Object.keys(users), 'outsider']) cookies[k] = await login(app, k === 'outsider' ? 'outsider@else.co' : `${k}@guide.co`);
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

describe('creating guidelines', () => {
  it('company and department guidelines are for publishers; project admins create their own project guidelines', async () => {
    await as('member').post('/guidelines', { scope: 'GLOBAL', title: 'Company' }).expect(403);
    await as('pa').post('/guidelines', { scope: 'GLOBAL', title: 'Company' }).expect(403);
    company = (await as('boss').post('/guidelines', { scope: 'GLOBAL', title: 'Company' }).expect(201)).body.id;
    await as('boss').post('/guidelines', { scope: 'GLOBAL', title: 'Again' }).expect(409);
    await as('boss').post('/guidelines', { scope: 'GLOBAL', title: 'Bad', projectId: projectP }).expect(400);

    await as('member').post('/guidelines', { scope: 'PROJECT', projectId: projectP, title: 'P rules' }).expect(403);
    await as('pa').post('/guidelines', { scope: 'PROJECT', projectId: projectQ, title: 'Q rules' }).expect(404);
    const res = await as('pa').post('/guidelines', { scope: 'PROJECT', projectId: projectP, title: 'P rules' }).expect(201);
    projectG = res.body.id;
    expect(res.body.access).toEqual({ canEdit: true, canPublish: false });
    await as('pa').post('/guidelines', { scope: 'PROJECT_DEPARTMENT', projectId: projectP, departmentId: marketing, title: 'P marketing' }).expect(400); // not a project department
    await as('boss').post('/guidelines', { scope: 'DEPARTMENT', departmentId: design, title: 'Design' }).expect(201);
  });
});

describe('drafts and publishing', () => {
  it('drafts are visible only to editors; readers see published versions', async () => {
    const res = await as('boss').put(`/guidelines/${company}/draft`, { note: 'First version', rules: [brand('#0055FF'), freeText] }).expect(200);
    expect(res.body).toMatchObject({ hasDraft: true, published: null, versions: [{ version: 1, status: 'DRAFT', ruleCount: 2 }] });
    const asMember = (await as('member').get(`/guidelines/${company}`).expect(200)).body;
    expect(asMember).toMatchObject({ hasDraft: false, versions: [], access: { canEdit: false } });
    await as('member').get(`/guidelines/${company}/versions/1`).expect(404);
    await as('pa').put(`/guidelines/${company}/draft`, { rules: [] }).expect(403);
    await as('boss').put(`/guidelines/${company}/draft`, { rules: [{ ...brand('x'), value: null }] }).expect(400); // topic without value
  });

  it('publishes the company guideline', async () => {
    await as('pa').post(`/guidelines/${company}/draft/publish`).expect(403);
    const res = await as('boss').post(`/guidelines/${company}/draft/publish`).expect(200);
    expect(res.body).toMatchObject({ published: { version: 1 }, hasDraft: false });
    expect((await as('member').get(`/guidelines/${company}/versions/1`).expect(200)).body.rules[0]).toMatchObject({ topic: 'brand.color.primary', value: '#0055FF' });
  });

  it('a MUST rule contradicting another MUST rule blocks publishing, and nothing changes', async () => {
    await as('pa').put(`/guidelines/${projectG}/draft`, { rules: [brand('red')] }).expect(200);
    const report = (await as('pa').get(`/guidelines/${projectG}/draft/check`).expect(200)).body;
    expect(report).toMatchObject({ blocking: 1, items: [{ severity: 'blocking', topic: 'brand.color.primary', other: { guideline: 'Company', scope: 'GLOBAL', version: 1 } }] });
    await as('pa').post(`/guidelines/${projectG}/draft/publish`).expect(403); // proposes, cannot publish
    const blocked = await as('boss').post(`/guidelines/${projectG}/draft/publish`).expect(409);
    expect(blocked.body.report.blocking).toBe(1);
    expect((await as('boss').get(`/guidelines/${projectG}`).expect(200)).body).toMatchObject({ published: null, hasDraft: true });
  });

  it('a project preference under a company MUST is a warning, not a block', async () => {
    await as('pa').put(`/guidelines/${projectG}/draft`, { rules: [brand('red', 'PREFERENCE'), { ...freeText, statement: 'Mention the client by name' }] }).expect(200);
    const report = (await as('pa').get(`/guidelines/${projectG}/draft/check`).expect(200)).body;
    expect(report).toMatchObject({ blocking: 0, items: [{ severity: 'warning' }] });
    await as('boss').post(`/guidelines/${projectG}/draft/publish`).expect(200);
  });
});

describe('versions stay intact', () => {
  it('publishing v2 supersedes v1 without changing it; diff shows the change', async () => {
    await as('boss').put(`/guidelines/${company}/draft`, { note: 'Softer colour rule', rules: [brand('#0044EE', 'PREFERENCE'), freeText] }).expect(200);
    await as('boss').post(`/guidelines/${company}/draft/publish`).expect(200);
    const detail = (await as('boss').get(`/guidelines/${company}`).expect(200)).body;
    expect(detail.versions.map((v: { version: number; status: string }) => [v.version, v.status])).toEqual([[2, 'PUBLISHED'], [1, 'SUPERSEDED']]);
    expect((await as('member').get(`/guidelines/${company}/versions/1`).expect(200)).body.rules[0]).toMatchObject({ value: '#0055FF', strength: 'STRICT' });

    const d = (await as('member').get(`/guidelines/${company}/diff?from=1&to=2`).expect(200)).body;
    expect(d).toMatchObject({ added: [], removed: [], changed: [{ before: { value: '#0055FF', strength: 'STRICT' }, after: { value: '#0044EE', strength: 'PREFERENCE' } }] });
  });

  it('the database refuses to change published or superseded versions and their rules', async () => {
    const v1 = await db.guidelineVersion.findFirstOrThrow({ where: { guidelineId: company, version: 1 } });
    await expect(db.guidelineRule.updateMany({ where: { versionId: v1.id }, data: { value: 'hacked' } })).rejects.toThrow(/frozen/);
    await expect(db.guidelineRule.deleteMany({ where: { versionId: v1.id } })).rejects.toThrow(/frozen/);
    await expect(db.guidelineVersion.update({ where: { id: v1.id }, data: { status: 'PUBLISHED' } })).rejects.toThrow(/cannot change/);
    await expect(db.guidelineVersion.delete({ where: { id: v1.id } })).rejects.toThrow(/only drafts/);
  });

  it('a draft can be discarded; the published version is untouched', async () => {
    await as('boss').put(`/guidelines/${company}/draft`, { rules: [] }).expect(200);
    await as('boss').del(`/guidelines/${company}/draft`).expect(204);
    await as('boss').del(`/guidelines/${company}/draft`).expect(404);
    expect((await as('member').get(`/guidelines/${company}`).expect(200)).body.published.version).toBe(2);
  });
});

describe('context resolver', () => {
  it('combines layers by precedence; a project rule overrides a company preference', async () => {
    const ctx = (await as('member').get(`/guidelines/resolve?projectId=${projectP}&departmentIds=${design}`).expect(200)).body;
    expect(ctx.versions.map((v: { title: string; version: number }) => [v.title, v.version])).toEqual([['Company', 2], ['P rules', 1]]); // Design dept guideline has no published version
    expect(ctx.rules.find((r: { topic: string }) => r.topic === 'brand.color.primary')).toMatchObject({ value: 'red', overrides: 'Company' });
    expect(ctx.text).toMatch(/^# Platform rules/);
    expect(ctx.text).toContain('SHOULD: Primary colour is red (overrides Company)');
  });

  it('follows project access', async () => {
    await as('stranger').get(`/guidelines/resolve?projectId=${projectP}`).expect(404);
    expect((await as('stranger').get('/guidelines/resolve').expect(200)).body.versions).toHaveLength(1); // company only
    await as('member').get('/guidelines/resolve?departmentIds=nope').expect(400);
  });
});

describe('visibility and audit', () => {
  it('project guidelines are invisible outside the project; other organizations see nothing', async () => {
    const titles = ((await as('stranger').get('/guidelines').expect(200)).body as { title: string }[]).map((g) => g.title);
    expect(titles).toEqual(['Company', 'Design']);
    await as('stranger').get(`/guidelines/${projectG}`).expect(404);
    await as('outsider').get(`/guidelines/${company}`).expect(404);
    expect((await as('outsider').get('/guidelines').expect(200)).body).toEqual([]);
  });

  it('records changes with ids and counts only', async () => {
    const rows = await db.auditLog.findMany({ where: { targetId: company }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.action)).toEqual([
      'guideline.created',
      'guideline.draft_saved',
      'guideline.published',
      'guideline.draft_saved',
      'guideline.published',
      'guideline.draft_saved',
      'guideline.draft_discarded',
    ]);
    expect(JSON.stringify(rows)).not.toContain('Primary colour');
  });
});
