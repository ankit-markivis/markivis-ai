import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import { seedReferenceData } from '../src/seed';
import { buildApp, createUser as makeUser, login as signIn, ORIGIN, PW, resetDb, testDb } from './helpers';

let db: PrismaClient;
let app: NestExpressApplication;
let orgId: string;
let otherOrgUserId: string;
let otherOrgDeptId: string;

const createUser = (organizationId: string, email: string, role: string) => makeUser(db, organizationId, email, role);
const login = (email: string, password = PW) => signIn(app, email, password);
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  db = testDb();
  await resetDb(db);
  orgId = await seedReferenceData(db, 'Test Co');
  const otherOrg = await seedReferenceData(db, 'Other Co');
  await createUser(orgId, 'admin@test.co', 'SUPER_ADMIN');
  await createUser(orgId, 'admin2@test.co', 'SUPER_ADMIN');
  await createUser(orgId, 'member@test.co', 'TEAM_MEMBER');
  otherOrgUserId = (await createUser(otherOrg, 'outsider@other.co', 'TEAM_MEMBER')).id;
  otherOrgDeptId = (await db.department.findFirstOrThrow({ where: { organizationId: otherOrg } })).id;
  app = await buildApp();
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

describe('authentication', () => {
  it('sets an HttpOnly, SameSite=Lax session cookie and returns the profile', async () => {
    const cookie = await login('Admin@Test.co'); // emails are case-insensitive
    expect(cookie[0]).toMatch(/^sid=/);
    expect(cookie[0]).toMatch(/HttpOnly/);
    expect(cookie[0]).toMatch(/SameSite=Lax/);
    const me = await http().get('/auth/me').set('Cookie', cookie).expect(200);
    expect(me.body).toMatchObject({ email: 'admin@test.co', roles: ['SUPER_ADMIN'] });
    expect(me.body.permissions).toContain('users.manage');
    expect(me.body).not.toHaveProperty('passwordHash');
  });

  it('gives the same answer for a wrong password and an unknown account, and audits without the email', async () => {
    const wrong = await http().post('/auth/login').set('Origin', ORIGIN).send({ email: 'admin@test.co', password: 'nope-nope-nope' });
    const unknown = await http().post('/auth/login').set('Origin', ORIGIN).send({ email: 'ghost@test.co', password: 'nope-nope-nope' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
    const failed = await db.auditLog.findMany({ where: { action: 'auth.login_failed' } });
    expect(failed.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(failed)).not.toMatch(/ghost@test\.co|nope-nope-nope/);
  });

  it('rejects cross-origin and origin-less state-changing requests', async () => {
    await http().post('/auth/login').set('Origin', 'http://evil.test').send({ email: 'admin@test.co', password: PW }).expect(403);
    await http().post('/auth/login').send({ email: 'admin@test.co', password: PW }).expect(403);
  });

  it('rejects malformed bodies with 400', async () => {
    await http().post('/auth/login').set('Origin', ORIGIN).send({ email: 'not-an-email' }).expect(400);
  });

  it('revokes the session on logout', async () => {
    const cookie = await login('member@test.co');
    await http().post('/auth/logout').set('Origin', ORIGIN).set('Cookie', cookie).expect(204);
    await http().get('/auth/me').set('Cookie', cookie).expect(401);
  });

  it('changing the password signs out other sessions but keeps the current one', async () => {
    const a = await login('member@test.co');
    const b = await login('member@test.co');
    await http().post('/auth/password').set('Origin', ORIGIN).set('Cookie', a).send({ currentPassword: 'wrong', newPassword: 'new-password-123' }).expect(401);
    await http().post('/auth/password').set('Origin', ORIGIN).set('Cookie', a).send({ currentPassword: PW, newPassword: 'new-password-123' }).expect(204);
    await http().get('/auth/me').set('Cookie', a).expect(200);
    await http().get('/auth/me').set('Cookie', b).expect(401);
    await login('member@test.co', 'new-password-123');
    // restore for other tests
    await http().post('/auth/password').set('Origin', ORIGIN).set('Cookie', a).send({ currentPassword: 'new-password-123', newPassword: PW }).expect(204);
  });

  it('rate-limits sign-in per IP', async () => {
    const limited = await buildApp(2);
    try {
      const attempt = () => request(limited.getHttpServer()).post('/auth/login').set('Origin', ORIGIN).send({ email: 'x@test.co', password: 'whatever-123' });
      expect((await attempt()).status).toBe(401);
      expect((await attempt()).status).toBe(401);
      expect((await attempt()).status).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

describe('authorization and tenant isolation', () => {
  it('team members cannot read or manage users', async () => {
    const cookie = await login('member@test.co');
    await http().get('/users').set('Cookie', cookie).expect(403);
    await http().post('/users').set('Origin', ORIGIN).set('Cookie', cookie).send({}).expect(403);
  });

  it('lists only users of the caller organization', async () => {
    const cookie = await login('admin@test.co');
    const res = await http().get('/users').set('Cookie', cookie).expect(200);
    const emails = res.body.map((u: { email: string }) => u.email);
    expect(emails).toContain('member@test.co');
    expect(emails).not.toContain('outsider@other.co');
  });

  it('treats users and departments of another organization as missing', async () => {
    const cookie = await login('admin@test.co');
    await http().patch(`/users/${otherOrgUserId}`).set('Origin', ORIGIN).set('Cookie', cookie).send({ status: 'DISABLED' }).expect(404);
    await http()
      .post('/users')
      .set('Origin', ORIGIN)
      .set('Cookie', cookie)
      .send({ email: 'x1@test.co', name: 'X', password: PW, roles: ['TEAM_MEMBER'], departmentIds: [otherOrgDeptId] })
      .expect(400);
    expect(await db.user.findUnique({ where: { email: 'x1@test.co' } })).toBeNull(); // transaction rolled back
  });

  it('creates a user with departments, rejects duplicates, and never stores or audits the password', async () => {
    const cookie = await login('admin@test.co');
    const dept = await db.department.findFirstOrThrow({ where: { organizationId: orgId, key: 'design' } });
    const body = { email: 'New@Test.co', name: 'New', password: 'brand-new-password', roles: ['PROJECT_ADMIN'], departmentIds: [dept.id] };
    const res = await http().post('/users').set('Origin', ORIGIN).set('Cookie', cookie).send(body).expect(201);
    expect(res.body).toMatchObject({ email: 'new@test.co', roles: ['PROJECT_ADMIN'], departments: [{ id: dept.id, name: 'Design' }] });
    await http().post('/users').set('Origin', ORIGIN).set('Cookie', cookie).send(body).expect(409);
    const stored = await db.user.findUniqueOrThrow({ where: { email: 'new@test.co' } });
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    const audits = await db.auditLog.findMany();
    expect(JSON.stringify(audits)).not.toContain('brand-new-password');
  });

  it('disabling a user ends their sessions immediately', async () => {
    const admin = await login('admin@test.co');
    const user = await db.user.findUniqueOrThrow({ where: { email: 'new@test.co' } });
    const theirs = await login('new@test.co', 'brand-new-password');
    await http().patch(`/users/${user.id}`).set('Origin', ORIGIN).set('Cookie', admin).send({ status: 'DISABLED' }).expect(200);
    await http().get('/auth/me').set('Cookie', theirs).expect(401);
    await http().post('/auth/login').set('Origin', ORIGIN).send({ email: 'new@test.co', password: 'brand-new-password' }).expect(401);
  });

  it('a Super Admin cannot demote or disable themselves, and the last Super Admin cannot be removed', async () => {
    const admin = await login('admin@test.co');
    const me = await db.user.findUniqueOrThrow({ where: { email: 'admin@test.co' } });
    const other = await db.user.findUniqueOrThrow({ where: { email: 'admin2@test.co' } });
    await http().patch(`/users/${me.id}`).set('Origin', ORIGIN).set('Cookie', admin).send({ roles: ['TEAM_MEMBER'] }).expect(400);
    await http().patch(`/users/${me.id}`).set('Origin', ORIGIN).set('Cookie', admin).send({ status: 'DISABLED' }).expect(400);
    // Demoting the second admin is fine: one remains.
    await http().patch(`/users/${other.id}`).set('Origin', ORIGIN).set('Cookie', admin).send({ roles: ['TEAM_MEMBER'] }).expect(200);
  });
});

describe('audit log', () => {
  it('is append-only at the database level', async () => {
    const row = await db.auditLog.findFirstOrThrow();
    await expect(db.auditLog.update({ where: { id: row.id }, data: { action: 'tampered' } })).rejects.toThrow(/append-only/);
    await expect(db.auditLog.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
  });
});
