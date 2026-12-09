import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NotFoundException } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import type { AssetDetail, CreativeJobView, SystemHealth } from '@companyai/shared';
import { loadEnv } from '../src/config/env';
import { LocalStorage } from '../src/documents/local-storage';
import { S3Storage } from '../src/documents/s3-storage';
import { seedReferenceData } from '../src/seed';
import { FakeS3 } from './fake-s3';
import { buildApp, createUser, login, ORIGIN, resetDb, ScriptedGateway, testDb, TINY_PNG } from './helpers';

const BUCKET = 'markai-test';
const s3 = new FakeS3(BUCKET);
const options = () => ({ bucket: BUCKET, region: 'us-east-1', endpoint: s3.endpoint, credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
const text = async (stream: AsyncIterable<Buffer>) => {
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(Buffer.from(c));
  return Buffer.concat(parts).toString();
};

beforeAll(() => s3.start());
afterAll(() => s3.stop());

describe('storage implementations (same contract)', () => {
  let dir: string;
  beforeAll(async () => (dir = await mkdtemp(path.join(os.tmpdir(), 'markai-local-'))));
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const cases: [string, () => LocalStorage | S3Storage][] = [
    ['local', () => new LocalStorage(dir)],
    ['s3', () => new S3Storage({ ...options(), prefix: 'files/2026' })],
  ];
  it.each(cases)('%s: put, read, stream, remove', async (_name, make) => {
    const storage = make();
    const key = await storage.put(Buffer.from('hello files'));
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect((await storage.read(key)).toString()).toBe('hello files');
    expect(await text(await storage.stream(key))).toBe('hello files');
    await storage.remove(key);
    await expect(storage.read(key)).rejects.toBeInstanceOf(NotFoundException);
    await expect(storage.stream(key)).rejects.toBeInstanceOf(NotFoundException);
    await storage.remove(key); // removing twice is fine
    expect(await storage.check()).toBe(true);
  });

  it.each(cases)('%s: refuses keys that are not server-made UUIDs (no path tricks)', async (_name, make) => {
    const storage = make();
    for (const bad of ['../secret', 'a/b', '', 'x'.repeat(36)]) {
      await expect(storage.read(bad)).rejects.toThrow('Invalid storage key');
      await expect(storage.remove(bad)).rejects.toThrow('Invalid storage key');
    }
  });

  it('s3: objects go under the prefix, and an unreachable bucket fails the health check', async () => {
    const key = await new S3Storage({ ...options(), prefix: 'files/2026' }).put(Buffer.from('x'));
    expect([...s3.objects.keys()]).toContain(`files/2026/${key}`);
    expect(await new S3Storage({ ...options(), bucket: 'no-such-bucket' }).check()).toBe(false);
    expect(await new LocalStorage(path.join(dir, 'missing-folder')).check()).toBe(false);
  });
});

describe('settings', () => {
  const base = { DATABASE_URL: 'postgresql://x:y@localhost/z', APP_BASE_URL: 'http://localhost:3000' };
  it('defaults to local disk', () => expect(loadEnv(base).STORAGE_BACKEND).toBe('local'));
  it('s3 needs a bucket, and credentials come as a pair', () => {
    expect(() => loadEnv({ ...base, STORAGE_BACKEND: 's3' })).toThrow('S3_BUCKET: Required when STORAGE_BACKEND=s3');
    expect(() => loadEnv({ ...base, STORAGE_BACKEND: 's3', S3_BUCKET: 'bkt', S3_ACCESS_KEY_ID: 'a' })).toThrow('both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY');
    expect(() => loadEnv({ ...base, STORAGE_BACKEND: 'ftp' })).toThrow('STORAGE_BACKEND');
    expect(loadEnv({ ...base, STORAGE_BACKEND: 's3', S3_BUCKET: 'bkt' }).S3_REGION).toBe('us-east-1');
    for (const bad of ['../up', 'a/../b', '.', 'a/./b', '/lead', 'trail/']) expect(() => loadEnv({ ...base, S3_PREFIX: bad })).toThrow('S3_PREFIX');
    expect(loadEnv({ ...base, S3_PREFIX: 'markai/prod.v2' }).S3_PREFIX).toBe('markai/prod.v2');
  });
  it('error text names variables, never values', () => {
    expect(() => loadEnv({ ...base, STORAGE_BACKEND: 's3', S3_BUCKET: 'bkt', S3_SECRET_ACCESS_KEY: 'super-secret-value' })).not.toThrow(/super-secret-value/);
  });
});

describe('the whole API on the S3 backend', () => {
  let db: PrismaClient;
  let app: NestExpressApplication;
  let cookie: string[];
  let project: string;
  const localDir = path.join(os.tmpdir(), 'companyai-int-documents');

  const http = () => request(app.getHttpServer());
  const withAuth = (r: request.Test) => r.set('Origin', ORIGIN).set('Cookie', cookie);

  beforeAll(async () => {
    db = testDb();
    await resetDb(db);
    const org = await seedReferenceData(db, 'S3 Co');
    const admin = await createUser(db, org, 'boss@s3.co', 'SUPER_ADMIN');
    project = (await db.project.create({ data: { organizationId: org, name: 'Client ABC', kind: 'CLIENT', createdById: admin.id } })).id;
    await db.aiModel.create({ data: { organizationId: org, modelId: 'acme/sdxl', label: 'SDXL', capabilities: ['IMAGE'], createdById: admin.id } });
    app = await buildApp(1000, new ScriptedGateway(), { STORAGE_BACKEND: 's3', S3_BUCKET: BUCKET, S3_ENDPOINT: s3.endpoint, S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test' });
    cookie = await login(app, 'boss@s3.co');
  });
  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
  });

  it('documents: upload, download and delete use the bucket, not the disk', async () => {
    const localBefore = await readdir(localDir).catch(() => []);
    const objectsBefore = s3.objects.size;
    const doc = (await withAuth(http().post(`/projects/${project}/documents`)).attach('file', Buffer.from('Zephyr launch budget is 40k euros.'), 'brief.txt').expect(201)).body as { id: string };
    expect(s3.objects.size).toBe(objectsBefore + 1);
    expect(await readdir(localDir).catch(() => [])).toEqual(localBefore); // nothing written locally

    const file = await withAuth(http().get(`/documents/${doc.id}/file`)).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    });
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain('attachment');
    expect((file.body as Buffer).toString()).toBe('Zephyr launch budget is 40k euros.');

    await withAuth(http().delete(`/documents/${doc.id}`)).expect(204);
    expect(s3.objects.size).toBe(objectsBefore);
  });

  it('images: upload, serve, edit (reads the source from S3), review path reads it too, delete', async () => {
    const png = Buffer.from(TINY_PNG, 'base64');
    const asset = (await withAuth(http().post(`/projects/${project}/creative/assets`)).attach('file', png, 'logo.png').expect(201)).body as AssetDetail;
    const objectsAfterUpload = s3.objects.size;

    const served = await withAuth(http().get(`/creative/assets/${asset.id}/file`)).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    });
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect((served.body as Buffer).equals(png)).toBe(true);

    const job = (await withAuth(http().post(`/creative/assets/${asset.id}/edits`)).send({ kind: 'EDIT', prompt: 'Make it blue', strength: 0.5, brand: { guidelines: false } }).expect(202)).body as CreativeJobView;
    let done = job;
    for (let i = 0; i < 100 && (done.status === 'QUEUED' || done.status === 'RUNNING'); i++) {
      await new Promise((r) => setTimeout(r, 20));
      done = (await withAuth(http().get(`/creative/jobs/${job.id}`)).expect(200)).body as CreativeJobView;
    }
    expect(done).toMatchObject({ status: 'SUCCEEDED' });
    expect(s3.objects.size).toBe(objectsAfterUpload + 1); // the edited version is a new object; the original stays

    await withAuth(http().delete(`/creative/assets/${asset.id}`)).expect(204);
    expect(s3.objects.size).toBe(objectsAfterUpload); // only the original's object is gone
    await withAuth(http().get(`/creative/assets/${asset.id}/file`)).expect(404);
  });

  it('system health says which backend is in use and whether it is reachable', async () => {
    const h = (await withAuth(http().get('/admin/system')).expect(200)).body as SystemHealth;
    expect(h.storage).toEqual({ ok: true, backend: 's3' });
  });
});
