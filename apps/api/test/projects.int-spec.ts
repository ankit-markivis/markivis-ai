import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import type { AuthUser } from '../src/auth/auth.types';
import { ProjectAccessService } from '../src/projects/project-access.service';
import { seedReferenceData } from '../src/seed';
import { buildApp, createUser, login, ORIGIN, resetDb, testDb } from './helpers';

let db: PrismaClient;
let app: NestExpressApplication;
const ids: Record<string, string> = {};
const cookies: Record<string, string[]> = {};
let projectId: string;
let otherOrgProjectId: string;
let designDept: string;
let otherOrgDept: string;

const http = () => request(app.getHttpServer());
const as = (who: string) => ({
  get: (url: string) => http().get(url).set('Cookie', cookies[who]),
  post: (url: string, body: object) => http().post(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  patch: (url: string, body: object) => http().patch(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  put: (url: string, body: object) => http().put(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  del: (url: string) => http().delete(url).set('Origin', ORIGIN).set('Cookie', cookies[who]),
});

beforeAll(async () => {
  db = testDb();
  await resetDb(db);
  const org = await seedReferenceData(db, 'Proj Co');
  const other = await seedReferenceData(db, 'Elsewhere');
  const users = { super: 'SUPER_ADMIN', pa: 'PROJECT_ADMIN', m1: 'TEAM_MEMBER', m2: 'TEAM_MEMBER' } as const;
  for (const [k, role] of Object.entries(users)) ids[k] = (await createUser(db, org, `${k}@proj.co`, role)).id;
  ids.outsider = (await createUser(db, other, 'outsider@else.co', 'SUPER_ADMIN')).id;
  designDept = (await db.department.findFirstOrThrow({ where: { organizationId: org, key: 'design' } })).id;
  otherOrgDept = (await db.department.findFirstOrThrow({ where: { organizationId: other } })).id;
  otherOrgProjectId = (await db.project.create({ data: { organizationId: other, name: 'Secret', kind: 'INTERNAL', createdById: ids.outsider } })).id;
  app = await buildApp();
  for (const k of [...Object.keys(users), 'outsider']) cookies[k] = await login(app, k === 'outsider' ? 'outsider@else.co' : `${k}@proj.co`);
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

describe('creating projects', () => {
  it('only Super Admins can create, with validation and case-insensitive unique names', async () => {
    await as('pa').post('/projects', { name: 'Client ABC', kind: 'INTERNAL' }).expect(403);
    await as('super').post('/projects', { name: 'Client ABC', kind: 'CLIENT' }).expect(400); // client name required
    await as('super').post('/projects', { name: 'Client ABC', kind: 'CLIENT', clientName: 'ABC', departmentIds: [otherOrgDept] }).expect(400);
    const res = await as('super')
      .post('/projects', { name: 'Client ABC', kind: 'CLIENT', clientName: 'ABC Ltd', description: 'B2B SaaS', departmentIds: [designDept] })
      .expect(201);
    projectId = res.body.id;
    expect(res.body).toMatchObject({ name: 'Client ABC', status: 'ACTIVE', departments: [{ id: designDept, name: 'Design' }], members: [] });
    expect(res.body.access).toMatchObject({ role: null, canDelete: true });
    await as('super').post('/projects', { name: 'client abc', kind: 'INTERNAL' }).expect(409);
  });
});

describe('membership rules', () => {
  it('Super Admin adds a project admin and a member; admin role needs a global admin role', async () => {
    await as('super').put(`/projects/${projectId}/members/${ids.m1}`, { role: 'ADMIN' }).expect(400);
    await as('super').put(`/projects/${projectId}/members/${ids.pa}`, { role: 'ADMIN' }).expect(200);
    const res = await as('super').put(`/projects/${projectId}/members/${ids.m1}`, { role: 'MEMBER' }).expect(200);
    expect(res.body.members.map((m: { email: string; role: string }) => `${m.email}:${m.role}`)).toEqual(['pa@proj.co:ADMIN', 'm1@proj.co:MEMBER']);
  });

  it('users of another organization cannot be added', async () => {
    await as('super').put(`/projects/${projectId}/members/${ids.outsider}`, { role: 'MEMBER' }).expect(404);
  });

  it('a project admin manages members but not admins, and cannot delete', async () => {
    await as('pa').put(`/projects/${projectId}/members/${ids.m2}`, { role: 'MEMBER' }).expect(200);
    await as('pa').put(`/projects/${projectId}/members/${ids.m2}`, { role: 'ADMIN' }).expect(403);
    await as('pa').del(`/projects/${projectId}/members/${ids.pa}`).expect(403); // removing an admin, even themselves
    await as('pa').del(`/projects/${projectId}/members/${ids.m2}`).expect(204);
    await as('pa').patch(`/projects/${projectId}`, { status: 'ON_HOLD', description: 'Updated' }).expect(200);
    await as('pa').del(`/projects/${projectId}`).expect(403);
  });

  it('a member can read but not change anything', async () => {
    const res = await as('m1').get(`/projects/${projectId}`).expect(200);
    expect(res.body.access).toEqual({ role: 'MEMBER', canEdit: false, canManageMembers: false, canManageAdmins: false, canDelete: false });
    await as('m1').patch(`/projects/${projectId}`, { name: 'Hijacked' }).expect(403);
    await as('m1').put(`/projects/${projectId}/members/${ids.m2}`, { role: 'MEMBER' }).expect(403);
  });
});

describe('isolation', () => {
  it('non-members get 404 on every project route and do not see it listed', async () => {
    expect((await as('m2').get('/projects').expect(200)).body).toEqual([]);
    await as('m2').get(`/projects/${projectId}`).expect(404);
    await as('m2').patch(`/projects/${projectId}`, { name: 'x1' }).expect(404);
    await as('m2').put(`/projects/${projectId}/members/${ids.m2}`, { role: 'MEMBER' }).expect(404);
    await as('m2').del(`/projects/${projectId}/members/${ids.m1}`).expect(404);
  });

  it('members see only their projects, with their role', async () => {
    const list = (await as('m1').get('/projects').expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: projectId, myRole: 'MEMBER', memberCount: 2, status: 'ON_HOLD' });
  });

  it('even a Super Admin cannot reach another organization’s project', async () => {
    await as('super').get(`/projects/${otherOrgProjectId}`).expect(404);
    expect((await as('super').get('/projects').expect(200)).body.map((p: { id: string }) => p.id)).not.toContain(otherOrgProjectId);
    await as('outsider').get(`/projects/${projectId}`).expect(404);
  });

  it('allowedProjectIds (the filter later phases use for retrieval) matches membership', async () => {
    const svc = app.get(ProjectAccessService);
    const actor = async (key: string) => {
      const u = await db.user.findUniqueOrThrow({ where: { id: ids[key] } });
      return { id: u.id, organizationId: u.organizationId, permissions: key === 'super' ? ['projects.manage'] : [] } as unknown as AuthUser;
    };
    expect(await svc.allowedProjectIds(await actor('m1'))).toEqual([projectId]);
    expect(await svc.allowedProjectIds(await actor('m2'))).toEqual([]);
    expect(await svc.allowedProjectIds(await actor('super'))).toEqual([projectId]);
  });

  it('removing a member revokes access immediately', async () => {
    await as('pa').del(`/projects/${projectId}/members/${ids.m1}`).expect(204);
    await as('m1').get(`/projects/${projectId}`).expect(404);
  });
});

describe('deletion and audit', () => {
  it('soft-deleted projects disappear for everyone and free the name', async () => {
    await as('super').del(`/projects/${projectId}`).expect(204);
    await as('super').get(`/projects/${projectId}`).expect(404);
    await as('pa').get(`/projects/${projectId}`).expect(404);
    expect(await db.project.findUnique({ where: { id: projectId } })).not.toBeNull(); // kept for history
    await as('super').post('/projects', { name: 'Client ABC', kind: 'INTERNAL' }).expect(201);
  });

  it('records every change with ids only', async () => {
    const rows = await db.auditLog.findMany({ where: { targetType: 'project', targetId: projectId }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.action)).toEqual([
      'project.created',
      'project.member_added',
      'project.member_added',
      'project.member_added',
      'project.member_removed',
      'project.updated',
      'project.member_removed',
      'project.deleted',
    ]);
    expect(JSON.stringify(rows)).not.toContain('B2B SaaS');
  });
});
