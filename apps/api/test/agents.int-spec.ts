import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import { seedReferenceData } from '../src/seed';
import { buildApp, createUser, login, ORIGIN, resetDb, testDb } from './helpers';

let db: PrismaClient;
let app: NestExpressApplication;
const ids: Record<string, string> = {};
const cookies: Record<string, string[]> = {};
let projectId: string;
let hiddenProjectId: string;
let designDept: string;
let agentId: string;

const http = () => request(app.getHttpServer());
const as = (who: string) => ({
  get: (url: string) => http().get(url).set('Cookie', cookies[who]),
  post: (url: string, body: object = {}) => http().post(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  patch: (url: string, body: object) => http().patch(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  del: (url: string) => http().delete(url).set('Origin', ORIGIN).set('Cookie', cookies[who]),
});
const listed = async (who: string) => ((await as(who).get('/agents').expect(200)).body as { id: string }[]).map((a) => a.id);

const base = { name: 'Brief writer', instructions: 'Write creative briefs in our house style.' };

beforeAll(async () => {
  db = testDb();
  await resetDb(db);
  const org = await seedReferenceData(db, 'Agent Co');
  const other = await seedReferenceData(db, 'Elsewhere');
  // owner, teammate (same project), designer (design dept), stranger (nothing), super (moderator)
  const users = { owner: 'TEAM_MEMBER', mate: 'TEAM_MEMBER', designer: 'TEAM_MEMBER', stranger: 'TEAM_MEMBER', super: 'SUPER_ADMIN' } as const;
  for (const [k, role] of Object.entries(users)) ids[k] = (await createUser(db, org, `${k}@agent.co`, role)).id;
  ids.outsider = (await createUser(db, other, 'outsider@else.co', 'SUPER_ADMIN')).id;
  designDept = (await db.department.findFirstOrThrow({ where: { organizationId: org, key: 'design' } })).id;
  await db.userDepartment.create({ data: { organizationId: org, userId: ids.designer, departmentId: designDept } });
  projectId = (await db.project.create({ data: { organizationId: org, name: 'Client ABC', kind: 'INTERNAL', createdById: ids.super } })).id;
  hiddenProjectId = (await db.project.create({ data: { organizationId: org, name: 'Secret', kind: 'INTERNAL', createdById: ids.super } })).id;
  for (const u of ['owner', 'mate']) await db.projectMember.create({ data: { organizationId: org, projectId, userId: ids[u], role: 'MEMBER', addedById: ids.super } });
  app = await buildApp();
  for (const k of [...Object.keys(users), 'outsider']) cookies[k] = await login(app, k === 'outsider' ? 'outsider@else.co' : `${k}@agent.co`);
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

describe('building agents', () => {
  it('validates, enforces project access, and starts at version 1', async () => {
    await as('owner').post('/agents', { ...base, tools: ['project_guidelines'] }).expect(400); // project tool without project
    await as('owner').post('/agents', { ...base, projectId: hiddenProjectId }).expect(404); // not a member
    const res = await as('owner').post('/agents', { ...base, projectId, tools: ['project_guidelines'], conversationStarters: ['Draft a brief'] }).expect(201);
    agentId = res.body.id;
    expect(res.body).toMatchObject({ currentVersion: 1, project: { id: projectId, name: 'Client ABC' }, shares: [], access: { level: 'OWNER', canShare: true } });
  });

  it('team members get a minimal people directory for sharing (own org, active only)', async () => {
    const res = await as('owner').get('/users/directory').expect(200);
    expect(res.body).toHaveLength(5);
    expect(Object.keys(res.body[0]).sort()).toEqual(['email', 'id', 'name']);
    await as('owner').get('/users').expect(403);
  });

  it('is private until shared', async () => {
    for (const who of ['mate', 'designer', 'stranger', 'outsider']) await as(who).get(`/agents/${agentId}`).expect(404);
    expect(await listed('mate')).toEqual([]);
  });

  it('re-checks the tools/project rule on the merged update', async () => {
    await as('owner').patch(`/agents/${agentId}`, { projectId: null }).expect(400);
    await as('owner').patch(`/agents/${agentId}`, { projectId: hiddenProjectId }).expect(404);
  });
});

describe('sharing', () => {
  it('shares with a person as USE: read-only, no shares list, no history', async () => {
    const res = await as('owner').post(`/agents/${agentId}/shares`, { targetType: 'USER', targetId: ids.stranger }).expect(201);
    expect(res.body.shares).toHaveLength(1);
    const view = await as('stranger').get(`/agents/${agentId}`).expect(200);
    // stranger is not in the project: its name is withheld
    expect(view.body).toMatchObject({ access: { level: 'USE', canEdit: false }, shares: null, project: { id: projectId, name: null } });
    await as('stranger').patch(`/agents/${agentId}`, { name: 'Hijack' }).expect(403);
    await as('stranger').get(`/agents/${agentId}/versions`).expect(403);
    await as('stranger').post(`/agents/${agentId}/shares`, { targetType: 'USER', targetId: ids.mate }).expect(403);
    await as('stranger').del(`/agents/${agentId}`).expect(403);
  });

  it('upgrades a person to EDIT; editors edit but cannot share or delete', async () => {
    await as('owner').post(`/agents/${agentId}/shares`, { targetType: 'USER', targetId: ids.stranger, permission: 'EDIT' }).expect(201);
    const res = await as('stranger').patch(`/agents/${agentId}`, { name: 'Brief writer v2' }).expect(200);
    expect(res.body).toMatchObject({ name: 'Brief writer v2', currentVersion: 2, access: { level: 'EDIT' } });
    await as('stranger').post(`/agents/${agentId}/shares`, { targetType: 'USER', targetId: ids.mate }).expect(403);
    await as('stranger').del(`/agents/${agentId}`).expect(403);
  });

  it('rejects EDIT for groups, the owner, other-org users and hidden projects', async () => {
    await as('owner').post(`/agents/${agentId}/shares`, { targetType: 'PROJECT', targetId: projectId, permission: 'EDIT' }).expect(400);
    await as('owner').post(`/agents/${agentId}/shares`, { targetType: 'USER', targetId: ids.owner }).expect(400);
    await as('owner').post(`/agents/${agentId}/shares`, { targetType: 'USER', targetId: ids.outsider }).expect(404);
    await as('owner').post(`/agents/${agentId}/shares`, { targetType: 'PROJECT', targetId: hiddenProjectId }).expect(404);
  });

  it('project and department shares follow live membership', async () => {
    await as('owner').post(`/agents/${agentId}/shares`, { targetType: 'PROJECT', targetId: projectId }).expect(201);
    await as('owner').post(`/agents/${agentId}/shares`, { targetType: 'DEPARTMENT', targetId: designDept }).expect(201);
    expect(await listed('mate')).toEqual([agentId]);
    expect(await listed('designer')).toEqual([agentId]);

    await db.projectMember.delete({ where: { projectId_userId: { projectId, userId: ids.mate } } });
    await db.userDepartment.deleteMany({ where: { userId: ids.designer } });
    await as('mate').get(`/agents/${agentId}`).expect(404);
    await as('designer').get(`/agents/${agentId}`).expect(404);
  });

  it('removing a share revokes access', async () => {
    const shares = (await as('owner').get(`/agents/${agentId}`).expect(200)).body.shares as { id: string; targetType: string }[];
    const personal = shares.find((s) => s.targetType === 'USER')!;
    await as('stranger').del(`/agents/${agentId}/shares/${personal.id}`).expect(403);
    await as('owner').del(`/agents/${agentId}/shares/${personal.id}`).expect(200);
    await as('stranger').get(`/agents/${agentId}`).expect(404);
  });
});

describe('versions', () => {
  it('restores an old version as a new version; history rows are insert-only', async () => {
    const res = await as('owner').post(`/agents/${agentId}/versions/1/restore`).expect(201);
    expect(res.body).toMatchObject({ name: 'Brief writer', currentVersion: 3 });
    const history = (await as('owner').get(`/agents/${agentId}/versions`).expect(200)).body as { version: number; editedBy: string }[];
    expect(history.map((h) => h.version)).toEqual([3, 2, 1]);
    await as('owner').post(`/agents/${agentId}/versions/99/restore`).expect(404);
    await expect(db.agentVersion.update({ where: { agentId_version: { agentId, version: 1 } }, data: { version: 50 } })).rejects.toThrow();
  });
});

describe('moderation and deletion', () => {
  it('a Super Admin sees every agent and can delete, but not edit', async () => {
    expect(await listed('super')).toContain(agentId);
    const view = await as('super').get(`/agents/${agentId}`).expect(200);
    // USE via the project share (Super Admins see every project); moderation adds delete, never edit
    expect(view.body.access).toMatchObject({ level: 'USE', canEdit: false, canDelete: true });
    expect(view.body.shares).not.toBeNull();
    await as('super').patch(`/agents/${agentId}`, { name: 'Nope' }).expect(403);
    await as('outsider').get(`/agents/${agentId}`).expect(404); // other org, even as Super Admin
    await as('super').del(`/agents/${agentId}`).expect(204);
    await as('owner').get(`/agents/${agentId}`).expect(404);
    const audit = await db.auditLog.findMany({ where: { targetId: agentId }, orderBy: { createdAt: 'asc' }, select: { action: true } });
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['agent.created', 'agent.updated', 'agent.shared', 'agent.unshared', 'agent.version_restored', 'agent.deleted']),
    );
  });
});
