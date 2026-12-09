import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AnthropicProvider, toAnthropic } from './anthropic';
import { OpenAiCompatibleProvider, openAiSize } from './openai-compatible';

/** A local HTTP server standing in for a provider: each test queues handlers and inspects what arrived. */
type Handler = (req: IncomingMessage & { body: string }, res: ServerResponse) => void;
let server: Server;
let base: string;
let queue: Handler[] = [];
let seen: (IncomingMessage & { body: string })[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const r = Object.assign(req, { body });
      seen.push(r);
      const h = queue.shift();
      if (!h) return res.writeHead(500).end('{"error":"no handler"}');
      h(r, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => {
  queue = [];
  seen = [];
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Handler => (_q, res) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
const sse = (events: string[]): Handler => (_q, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) res.write(e);
  res.end();
};
const bodyOf = (i: number) => JSON.parse(seen[i].body) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as Error & { getStatus(): number };
  }
  throw new Error('expected a failure');
}

const openai = (extra: object = {}) => new OpenAiCompatibleProvider({ id: 'openai', baseUrl: base, apiKey: 'sk-test', keyName: 'OPENAI_API_KEY', embedding: 'openai', images: 'openai', ...extra });

describe('OpenAI-compatible adapter', () => {
  it('sends the OpenAI wire format (tools, images as data URLs, bearer key) and reads tool calls and usage', async () => {
    queue.push(json(200, { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'lookup', arguments: '{"q":"x"}' } }] } }], usage: { prompt_tokens: 7, completion_tokens: 2 } }));
    const r = await openai().chat({
      provider: 'openai',
      model: 'gpt-test',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'what is this' }, { type: 'image', mimeType: 'image/png', base64: 'AAA' }] }],
      tools: [{ name: 'lookup', description: 'd', parameters: { type: 'object' } }],
    });
    expect(r).toEqual({ content: null, toolCalls: [{ id: 'c1', name: 'lookup', arguments: '{"q":"x"}' }], usage: { promptTokens: 7, completionTokens: 2 } });
    expect(seen[0].url).toBe('/chat/completions');
    expect(seen[0].headers.authorization).toBe('Bearer sk-test');
    const b = bodyOf(0);
    expect(b.messages[0].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } });
    expect(b.tools).toEqual([{ type: 'function', function: { name: 'lookup', description: 'd', parameters: { type: 'object' } } }]);
    expect(b).toMatchObject({ max_tokens: 1500, temperature: 0.2 });
  });

  it("uses OpenAI's current parameters when asked (no temperature)", async () => {
    queue.push(json(200, { choices: [{ message: { content: 'ok' } }] }));
    await openai({ modernParams: true }).chat({ provider: 'openai', model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    expect(bodyOf(0).max_completion_tokens).toBe(1500);
    expect(bodyOf(0)).not.toHaveProperty('temperature');
  });

  it('streams deltas and usage from server-sent events', async () => {
    queue.push(
      sse([
        'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n',
        'data: [DONE]\n\n',
      ]),
    );
    const out = [];
    for await (const c of openai().stream({ provider: 'openai', model: 'm', messages: [{ role: 'user', content: 'hi' }] }, new AbortController().signal)) out.push(c);
    expect(out).toEqual([{ delta: 'Hel' }, { delta: 'lo' }, { usage: { promptTokens: 3, completionTokens: 2 } }]);
    expect(bodyOf(0)).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it('retries a 503 and then succeeds', async () => {
    queue.push(json(503, { error: 'busy' }, { 'retry-after': '0' }), json(200, { choices: [{ message: { content: 'ok' } }] }));
    const r = await openai().chat({ provider: 'openai', model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.content).toBe('ok');
    expect(seen).toHaveLength(2);
  });

  it('does not retry bad credentials and names the provider, never the key', async () => {
    queue.push(json(401, { error: { message: 'Incorrect API key provided' } }));
    const e = await failure(openai().chat({ provider: 'openai', model: 'm', messages: [{ role: 'user', content: 'hi' }] }));
    expect(e.getStatus()).toBe(503);
    expect(e.message).toBe("OpenAI rejected the server's credentials: Incorrect API key provided");
    expect(e.message).not.toContain('sk-test');
    expect(seen).toHaveLength(1);
  });

  it('maps a persistent 429 to 429 after retrying', async () => {
    queue.push(...[0, 1, 2].map(() => json(429, { error: 'slow down' }, { 'retry-after': '0' })));
    const e = await failure(openai().chat({ provider: 'openai', model: 'm', messages: [{ role: 'user', content: 'hi' }] }));
    expect(e.getStatus()).toBe(429);
    expect(seen).toHaveLength(3);
  });

  it('refuses to run without its key, naming the setting', async () => {
    const p = new OpenAiCompatibleProvider({ id: 'gemini', baseUrl: base, keyName: 'GEMINI_API_KEY' });
    expect(p.configured).toBe(false);
    await expect(p.chat({ provider: 'gemini', model: 'm', messages: [] })).rejects.toThrow('Google Gemini is not connected (GEMINI_API_KEY is not set on the server)');
    expect(seen).toHaveLength(0);
  });

  it('local OpenAI-compatible servers need only a base URL', () => {
    expect(new OpenAiCompatibleProvider({ id: 'openai_compatible', baseUrl: base, keyName: 'X', keyOptional: true }).configured).toBe(true);
    expect(new OpenAiCompatibleProvider({ id: 'openai_compatible', keyName: 'X', keyOptional: true }).configured).toBe(false);
  });

  it('returns embeddings in input order', async () => {
    queue.push(json(200, { data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] }));
    expect(await openai().embed('emb', ['a', 'b'])).toEqual([[1, 0], [0, 1]]);
    expect(bodyOf(0)).toEqual({ model: 'emb', input: ['a', 'b'] });
  });

  it('generates images from base64 responses and maps aspect ratios to supported sizes', async () => {
    queue.push(json(200, { data: [{ b64_json: Buffer.from('png-bytes').toString('base64') }] }));
    const img = await openai().generateImage({ provider: 'openai', modelId: 'img', prompt: 'a cat', width: 1920, height: 1080 }, new AbortController().signal);
    expect(img.bytes.toString()).toBe('png-bytes');
    expect(seen[0].url).toBe('/images/generations');
    expect(bodyOf(0)).toEqual({ model: 'img', prompt: 'a cat', size: '1536x1024', n: 1 });
    expect([openAiSize(1024, 1024), openAiSize(1080, 1920)]).toEqual(['1024x1024', '1024x1536']);
  });

  it('does not follow image URLs returned by the provider (SSRF)', async () => {
    queue.push(json(200, { data: [{ url: 'http://169.254.169.254/latest' }] }));
    await expect(openai().generateImage({ provider: 'openai', modelId: 'img', prompt: 'x', width: 1, height: 1 }, new AbortController().signal)).rejects.toThrow('returned no image');
    expect(seen).toHaveLength(1);
  });

  it('Hugging Face text-to-image returns the raw image body', async () => {
    queue.push((_q, res) => res.writeHead(200, { 'content-type': 'image/jpeg' }).end(Buffer.from('jpeg')));
    const hf = new OpenAiCompatibleProvider({ id: 'huggingface', baseUrl: base, apiKey: 'hf_x', keyName: 'HF_TOKEN', images: 'hf-inference', inferenceBaseUrl: `${base}/hf` });
    const img = await hf.generateImage({ provider: 'huggingface', modelId: 'org/sdxl:fal', prompt: 'p', negativePrompt: 'n', width: 768, height: 512, seed: 4 }, new AbortController().signal);
    expect(img).toEqual({ bytes: Buffer.from('jpeg'), mimeType: 'image/jpeg' });
    expect(seen[0].url).toBe('/hf/org/sdxl');
    expect(bodyOf(0)).toEqual({ inputs: 'p', parameters: { width: 768, height: 512, negative_prompt: 'n', seed: 4 } });
  });
});

describe('Anthropic adapter (official SDK against a fake server)', () => {
  const anthropic = () => new AnthropicProvider('sk-ant-test', base);
  const msg = (content: unknown[], stop_reason = 'end_turn') => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-test',
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 11, output_tokens: 4 },
  });

  it('translates messages: system top-level, tool calls and results as blocks, parallel results merged', () => {
    const r = toAnthropic([
      { role: 'system', content: 'S1' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'checking', tool_calls: [{ id: 't1', type: 'function', function: { name: 'a', arguments: '{"x":1}' } }, { id: 't2', type: 'function', function: { name: 'b', arguments: 'not json' } }] },
      { role: 'tool', tool_call_id: 't1', content: 'r1' },
      { role: 'tool', tool_call_id: 't2', content: 'r2' },
    ]);
    expect(r.system).toBe('S1');
    expect(r.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'checking' }, { type: 'tool_use', id: 't1', name: 'a', input: { x: 1 } }, { type: 'tool_use', id: 't2', name: 'b', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'r1' }, { type: 'tool_result', tool_use_id: 't2', content: 'r2' }] },
    ]);
  });

  it('chat: sends a Messages API request and reads text, tool_use and usage', async () => {
    queue.push(json(200, msg([{ type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 'tu1', name: 'lookup', input: { q: 'x' } }], 'tool_use')));
    const r = await anthropic().chat({
      provider: 'anthropic',
      model: 'claude-test',
      messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: [{ type: 'image', mimeType: 'image/png', base64: 'AAA' }, { type: 'text', text: 'what?' }] }],
      tools: [{ name: 'lookup', description: 'd', parameters: { type: 'object', properties: {} } }],
    });
    expect(r).toEqual({ content: 'Let me check.', toolCalls: [{ id: 'tu1', name: 'lookup', arguments: '{"q":"x"}' }], usage: { promptTokens: 11, completionTokens: 4 } });
    expect(seen[0].url).toBe('/v1/messages');
    expect(seen[0].headers.authorization ?? seen[0].headers['x-api-key']).toMatch(/sk-ant-test/);
    const b = bodyOf(0);
    expect(b).toMatchObject({ model: 'claude-test', system: 'Be brief.', tools: [{ name: 'lookup', description: 'd', input_schema: { type: 'object', properties: {} } }] });
    expect(b.messages[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } });
    expect(b).not.toHaveProperty('temperature');
  });

  it('stream: yields text deltas, then usage from the final message', async () => {
    const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    queue.push(
      sse([
        ev('message_start', { message: msg([], null as unknown as string) }),
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Hel' } }),
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'lo' } }),
        ev('content_block_stop', { index: 0 }),
        ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }),
        ev('message_stop', {}),
      ]),
    );
    const out = [];
    for await (const c of anthropic().stream({ provider: 'anthropic', model: 'claude-test', messages: [{ role: 'user', content: 'hi' }] }, new AbortController().signal)) out.push(c);
    expect(out).toEqual([{ delta: 'Hel' }, { delta: 'lo' }, { usage: { promptTokens: 11, completionTokens: 5 } }]);
  });

  it('a refusal is an error, not an empty answer', async () => {
    queue.push(json(200, msg([], 'refusal')));
    await expect(anthropic().chat({ provider: 'anthropic', model: 'm', messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow('The model declined this request');
  });

  it('normalizes API errors', async () => {
    queue.push(json(404, { type: 'error', error: { type: 'not_found_error', message: 'model: claude-nope' } }));
    await expect(anthropic().chat({ provider: 'anthropic', model: 'claude-nope', messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow(
      'Anthropic does not know this model: model: claude-nope',
    );
  });

  it('is not connected without a key and has no embeddings or images', async () => {
    const p = new AnthropicProvider(undefined, base);
    expect(p.configured).toBe(false);
    await expect(p.chat({ provider: 'anthropic', model: 'm', messages: [] })).rejects.toThrow('Anthropic is not connected (ANTHROPIC_API_KEY is not set on the server)');
    await expect(anthropic().embed()).rejects.toThrow('Anthropic models cannot create embeddings here');
  });
});
