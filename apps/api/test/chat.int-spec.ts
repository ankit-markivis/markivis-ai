import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '@companyai/database';
import type { ChatStreamEvent, ConversationDetail } from '@companyai/shared';
import { seedReferenceData } from '../src/seed';
import { buildApp, createUser, login, ORIGIN, resetDb, say, ScriptedGateway, testDb } from './helpers';

let db: PrismaClient;
let app: NestExpressApplication;
const ai = new ScriptedGateway();
const ids: Record<string, string> = {};
const cookies: Record<string, string[]> = {};
let org: string;
let project: string;
let modelA: string;
let modelB: string;

const http = () => request(app.getHttpServer());
const as = (who: string) => ({
  get: (url: string) => http().get(url).set('Cookie', cookies[who]),
  post: (url: string, body: object = {}) => http().post(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  put: (url: string, body: object) => http().put(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  patch: (url: string, body: object) => http().patch(url).set('Origin', ORIGIN).set('Cookie', cookies[who]).send(body),
  del: (url: string) => http().delete(url).set('Origin', ORIGIN).set('Cookie', cookies[who]),
});
/** Sends a chat message and returns the parsed SSE events. */
const send = async (who: string, id: string, content: string) => {
  const res = await as(who).post(`/chat/conversations/${id}/messages`, { content }).buffer(true).parse((r, cb) => {
    let s = '';
    r.on('data', (c: Buffer) => (s += c.toString()));
    r.on('end', () => cb(null, s));
  });
  return { status: res.status, type: res.headers['content-type'] as string, events: parseEvents(res.body as string) };
};
const parseEvents = (text: string): ChatStreamEvent[] =>
  typeof text === 'string' ? text.split('\n\n').filter((b) => b.startsWith('data: ')).map((b) => JSON.parse(b.slice(6))) : [];
const newChat = async (who: string, body: object = {}) => (await as(who).post('/chat/conversations', body).expect(201)).body as ConversationDetail;
const systemPrompt = () => (ai.requests.at(-1)!.messages[0] as { content: string }).content;
const publishCompany = async (gid: string, statement: string) => {
  await as('boss').put(`/guidelines/${gid}/draft`, { rules: [{ section: 'Tone', strength: 'PREFERENCE', statement }] }).expect(200);
  await as('boss').post(`/guidelines/${gid}/draft/publish`).expect(200);
};

beforeAll(async () => {
  db = testDb();
  await resetDb(db);
  org = await seedReferenceData(db, 'Chat Co');
  const other = await seedReferenceData(db, 'Elsewhere');
  const users = { boss: 'SUPER_ADMIN', member: 'TEAM_MEMBER', mate: 'TEAM_MEMBER' } as const;
  for (const [k, role] of Object.entries(users)) ids[k] = (await createUser(db, org, `${k}@chat.co`, role)).id;
  ids.outsider = (await createUser(db, other, 'outsider@else.co', 'SUPER_ADMIN')).id;
  project = (await db.project.create({ data: { organizationId: org, name: 'Client ABC', kind: 'CLIENT', createdById: ids.boss } })).id;
  await db.projectMember.create({ data: { organizationId: org, projectId: project, userId: ids.member, role: 'MEMBER', addedById: ids.boss } });
  app = await buildApp(1000, ai);
  for (const k of [...Object.keys(users), 'outsider']) cookies[k] = await login(app, k === 'outsider' ? 'outsider@else.co' : `${k}@chat.co`);
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
});

describe('models', () => {
  it('a chat needs a model; the chat default comes first', async () => {
    await as('member').post('/chat/conversations', {}).expect(409);
    await as('member').get('/chat/models').expect(200).expect([]);
    modelA = (await as('boss').post('/models', { modelId: 'acme/chat-a', label: 'A', capabilities: ['CHAT'] }).expect(201)).body.id;
    modelB = (await as('boss').post('/models', { modelId: 'acme/chat-b', label: 'B', capabilities: ['CHAT'] }).expect(201)).body.id;
    const img = (await as('boss').post('/models', { modelId: 'acme/image', label: 'Img', capabilities: ['IMAGE'] }).expect(201)).body.id;
    await as('boss').patch(`/models/${img}`, { isChatDefault: true }).expect(400);
    await as('boss').patch(`/models/${modelA}`, { isChatDefault: true }).expect(200);
    await as('boss').patch(`/models/${modelB}`, { isChatDefault: true }).expect(200); // moves the default
    expect((await as('member').get('/chat/models').expect(200)).body).toEqual([
      { id: modelB, label: 'B', isDefault: true },
      { id: modelA, label: 'A', isDefault: false },
    ]);
    await as('outsider').get('/chat/models').expect(200).expect([]);
  });
});

describe('conversations', () => {
  let chatId: string;

  it('creates a private conversation with the default model', async () => {
    await as('member').post('/chat/conversations', { modelId: ids.boss }).expect(400); // not a model
    const c = await newChat('member');
    expect(c).toMatchObject({ title: 'New chat', model: { id: modelB, label: 'B' }, project: null, agent: null, messages: [] });
    chatId = c.id;
    for (const who of ['mate', 'boss', 'outsider']) {
      await as(who).get(`/chat/conversations/${chatId}`).expect(404);
      await as(who).post(`/chat/conversations/${chatId}/messages`, { content: 'hi' }).expect(404);
      await as(who).del(`/chat/conversations/${chatId}`).expect(404);
    }
    expect((await as('mate').get('/chat/conversations').expect(200)).body).toEqual([]);
  });

  it('streams the answer as Server-Sent Events and saves both messages', async () => {
    await as('member').post(`/chat/conversations/${chatId}/messages`, { content: '' }).expect(400);
    ai.next(say('Hello there, friend!'));
    const r = await send('member', chatId, 'Say hello');
    expect(r.status).toBe(200);
    expect(r.type).toMatch(/^text\/event-stream/);
    expect(r.events.map((e) => e.type)).toEqual(['start', 'delta', 'delta', 'delta', 'done']);
    const text = r.events.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join('');
    expect(text).toBe('Hello there, friend!');
    expect(r.events.at(-1)).toMatchObject({ type: 'done', message: { role: 'assistant', content: text, status: 'COMPLETE', model: 'acme/chat-b' } });
    expect(ai.requests.at(-1)!.model).toBe('acme/chat-b');

    const c = (await as('member').get(`/chat/conversations/${chatId}`).expect(200)).body as ConversationDetail;
    expect(c.title).toBe('Say hello');
    expect(c.messages.map((m) => [m.role, m.content, m.status])).toEqual([
      ['user', 'Say hello', 'COMPLETE'],
      ['assistant', text, 'COMPLETE'],
    ]);
    const saved = await db.chatMessage.findFirstOrThrow({ where: { conversationId: chatId, role: 'ASSISTANT' } });
    expect(saved).toMatchObject({ promptTokens: 10, completionTokens: 3 });
  });

  it('sends the history with the next message', async () => {
    ai.next(say('Again'));
    await send('member', chatId, 'Once more');
    expect(ai.requests.at(-1)!.messages.slice(1).map((m) => [m.role, (m as { content: string }).content])).toEqual([
      ['user', 'Say hello'],
      ['assistant', 'Hello there, friend!'],
      ['user', 'Once more'],
    ]);
  });

  it('a model failure becomes an error event and a FAILED message', async () => {
    const r = await send('member', chatId, 'Nothing scripted'); // ScriptedGateway throws
    expect(r.events.map((e) => e.type)).toEqual(['start', 'error', 'done']);
    expect(r.events.at(-1)).toMatchObject({ message: { status: 'FAILED', error: 'The model failed to answer' } });
  });

  it('closing the connection stops the answer and saves what was written', async () => {
    await app.listen(0, '127.0.0.1');
    ai.chunkDelayMs = 150;
    ai.next(say('one two three four five six'));
    const abort = new AbortController();
    const res = await fetch(`${await app.getUrl()}/chat/conversations/${chatId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: cookies.member.map((c) => c.split(';')[0]).join('; ') },
      body: JSON.stringify({ content: 'Long answer please' }),
      signal: abort.signal,
    });
    const reader = res.body!.getReader();
    await reader.read(); // the start event
    abort.abort();
    await reader.cancel().catch(() => undefined);
    let m;
    for (let i = 0; i < 50; i++) {
      m = await db.chatMessage.findFirst({ where: { conversationId: chatId, role: 'ASSISTANT' }, orderBy: { createdAt: 'desc' } });
      if (m?.status !== 'STREAMING') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    ai.chunkDelayMs = 0;
    expect(m?.status).toBe('STOPPED');
  });

  it('Stop ends the answer even while the connection stays open, and returns once it is saved', async () => {
    ai.chunkDelayMs = 150;
    ai.next(say('one two three four five six'));
    const res = await fetch(`${await app.getUrl()}/chat/conversations/${chatId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: cookies.member.map((c) => c.split(';')[0]).join('; ') },
      body: JSON.stringify({ content: 'Another long one' }),
    });
    const reader = res.body!.getReader();
    await reader.read();
    await as('mate').post(`/chat/conversations/${chatId}/stop`).expect(404);
    const c = (await as('member').post(`/chat/conversations/${chatId}/stop`).expect(200)).body as ConversationDetail;
    expect(c.messages.at(-1)).toMatchObject({ role: 'assistant', status: 'STOPPED' });
    let rest = '';
    for (let r = await reader.read(); !r.done; r = await reader.read()) rest += new TextDecoder().decode(r.value);
    expect(parseEvents(rest).at(-1)).toMatchObject({ type: 'done', message: { status: 'STOPPED' } });
    ai.chunkDelayMs = 0;
  });

  it('reports a missing provider token before saving anything', async () => {
    const before = await db.chatMessage.count();
    ai.connected = false;
    await as('member').post(`/chat/conversations/${chatId}/messages`, { content: 'hi' }).expect(503);
    ai.connected = true;
    expect(await db.chatMessage.count()).toBe(before);
  });

  it('search finds the owner\'s chats by title or message text, never anyone else\'s', async () => {
    const titles = async (who: string, q: string) => ((await as(who).get(`/chat/conversations?q=${encodeURIComponent(q)}`).expect(200)).body as { id: string }[]).map((c) => c.id);
    expect(await titles('member', 'FRIEND')).toContain(chatId); // assistant text, case-insensitive
    expect(await titles('member', 'say hel')).toContain(chatId); // title
    expect(await titles('member', '%')).toEqual([]); // LIKE wildcards are literal
    expect(await titles('mate', 'friend')).toEqual([]);
    expect(await titles('boss', 'friend')).toEqual([]); // Super Admins do not see other people's chats either
    await as('member').get(`/chat/conversations?q=${'x'.repeat(201)}`).expect(400);
  });

  it('only the owner rates answers, and only assistant answers', async () => {
    const c = (await as('member').get(`/chat/conversations/${chatId}`).expect(200)).body as ConversationDetail;
    const [question, answer] = c.messages;
    const url = (m: string) => `/chat/conversations/${chatId}/messages/${m}/feedback`;
    expect((await as('member').put(url(answer.id), { rating: 'down' }).expect(200)).body).toMatchObject({ id: answer.id, feedback: 'down' });
    await as('member').put(url(answer.id), { rating: 'sideways' }).expect(400);
    await as('member').put(url(question.id), { rating: 'up' }).expect(404);
    await as('mate').put(url(answer.id), { rating: 'up' }).expect(404);
    await as('outsider').put(url(answer.id), { rating: 'up' }).expect(404);
    expect((await as('member').put(url(answer.id), { rating: null }).expect(200)).body.feedback).toBeNull();
    expect((await db.chatMessage.findUniqueOrThrow({ where: { id: answer.id } })).feedback).toBeNull();
  });

  it('renames, switches model and deletes', async () => {
    await as('member').patch(`/chat/conversations/${chatId}`, { modelId: ids.mate }).expect(400);
    const c = (await as('member').patch(`/chat/conversations/${chatId}`, { title: 'Greetings', modelId: modelA }).expect(200)).body;
    expect(c).toMatchObject({ title: 'Greetings', model: { id: modelA } });
    await as('member').del(`/chat/conversations/${chatId}`).expect(204);
    await as('member').get(`/chat/conversations/${chatId}`).expect(404);
    expect(await db.auditLog.count({ where: { action: 'chat.conversation_deleted', targetId: chatId } })).toBe(1);
  });
});

describe('project chats', () => {
  it('need project access, at creation and afterwards', async () => {
    await as('mate').post('/chat/conversations', { projectId: project }).expect(404);
    const c = await newChat('member', { projectId: project });
    expect(c.project).toEqual({ id: project, name: 'Client ABC' });
    ai.next(say('ok'));
    await send('member', c.id, 'Hi');
    expect(systemPrompt()).toContain('project "Client ABC"');

    await db.projectMember.deleteMany({ where: { projectId: project, userId: ids.member } });
    await as('member').get(`/chat/conversations/${c.id}`).expect(404);
    await as('member').post(`/chat/conversations/${c.id}/messages`, { content: 'hi' }).expect(404);
    expect(((await as('member').get('/chat/conversations').expect(200)).body as { id: string }[]).map((x) => x.id)).not.toContain(c.id);
    await db.projectMember.create({ data: { organizationId: org, projectId: project, userId: ids.member, role: 'MEMBER', addedById: ids.boss } });
  });
});

describe('guideline pinning', () => {
  it('keeps the versions a conversation started with until the user refreshes', async () => {
    const gid = (await as('boss').post('/guidelines', { scope: 'GLOBAL', title: 'Company' }).expect(201)).body.id;
    await publishCompany(gid, 'Write in plain English');
    const c = await newChat('member');
    expect(c.context).toMatchObject({ pinned: [{ title: 'Company', version: 1 }], stale: false });

    await publishCompany(gid, 'Write in British English');
    const stale = (await as('member').get(`/chat/conversations/${c.id}`).expect(200)).body as ConversationDetail;
    expect(stale.context).toMatchObject({ pinned: [{ version: 1 }], latest: [{ version: 2 }], stale: true });
    ai.next(say('ok'));
    await send('member', c.id, 'Hi');
    expect(systemPrompt()).toContain('Write in plain English');
    expect(systemPrompt()).not.toContain('British');

    const fresh = (await as('member').post(`/chat/conversations/${c.id}/context/refresh`).expect(200)).body as ConversationDetail;
    expect(fresh.context).toMatchObject({ pinned: [{ version: 2 }], stale: false });
    ai.next(say('ok'));
    await send('member', c.id, 'Hi again');
    expect(systemPrompt()).toContain('Write in British English');
  });

  it('task instructions come last', async () => {
    const c = await newChat('member', { instructions: 'Answer in one sentence.' });
    ai.next(say('ok'));
    await send('member', c.id, 'Hi');
    const s = systemPrompt();
    expect(s.indexOf('# Task instructions')).toBeGreaterThan(s.indexOf('Write in British English'));
  });
});

describe('agents', () => {
  let agentId: string;
  let shareId: string;
  let chatId: string;

  it('an agent can choose its model; it must be an enabled chat model', async () => {
    const base = { name: 'Brief writer', instructions: 'Write creative briefs in our house style.' };
    await as('member').post('/agents', { ...base, modelId: ids.boss }).expect(400);
    const a = (await as('member').post('/agents', { ...base, modelId: modelA, projectId: project, tools: ['project_guidelines'] }).expect(201)).body;
    expect(a.model).toEqual({ id: modelA, label: 'A' });
    agentId = a.id;
  });

  it('only people the agent is shared with can chat with it, with their own project access', async () => {
    await as('mate').post('/chat/conversations', { agentId }).expect(404);
    // the owner can access the project, so the agent's project guidelines apply
    const own = await newChat('member', { agentId });
    expect(own).toMatchObject({ project: { id: project }, agent: { id: agentId, name: 'Brief writer' }, model: { id: modelA }, title: 'Brief writer' });
    ai.next(say('A brief'));
    await send('member', own.id, 'Brief for a launch');
    expect(ai.requests.at(-1)!.model).toBe('acme/chat-a');
    expect(systemPrompt()).toContain('# Agent: Brief writer');
    expect(systemPrompt()).toContain('Write creative briefs in our house style.');
    expect(systemPrompt()).toContain('project "Client ABC"');

    // mate is not in the project: the agent runs with mate's rights, so the project is dropped
    shareId = (await as('member').post(`/agents/${agentId}/shares`, { targetType: 'USER', targetId: ids.mate }).expect(201)).body.shares[0].id;
    const c = await newChat('mate', { agentId });
    expect(c).toMatchObject({ project: null, model: { id: modelA } });
    expect(c.context.notes.join(' ')).toContain('cannot access that project');
    chatId = c.id;
    ai.next(say('ok'));
    await send('mate', chatId, 'Hi');
    expect(systemPrompt()).not.toContain('Client ABC');
  });

  it('stops working when the share is removed', async () => {
    await as('member').del(`/agents/${agentId}/shares/${shareId}`).expect(200);
    await as('mate').post(`/chat/conversations/${chatId}/messages`, { content: 'More' }).expect(403);
    const c = (await as('mate').get(`/chat/conversations/${chatId}`).expect(200)).body as ConversationDetail;
    expect(c.context.notes.join(' ')).toContain('no longer shared');
  });
});

describe('secrets', () => {
  it('no response carries the provider token or base URL', async () => {
    const leaks = [process.env.HF_TOKEN, process.env.MODEL_GATEWAY_BASE_URL].filter((x): x is string => !!x && x.length > 8);
    const bodies = [
      (await as('member').get('/chat/models')).text,
      (await as('member').get('/chat/conversations')).text,
      (await as('boss').get('/models')).text,
    ];
    for (const b of bodies) for (const s of leaks) expect(b).not.toContain(s);
  });
});
