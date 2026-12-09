import { createServer as createHttp1, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttp2, type Http2ServerRequest, type Http2ServerResponse } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { BedrockProvider, toBedrock } from './bedrock';
import { OpenAiCompatibleProvider } from './openai-compatible';
import { vertexBaseUrl, vertexProvider } from './vertex';

type Res = ServerResponse | Http2ServerResponse;
type Seen = { url?: string; headers: IncomingMessage['headers']; body: string };
let base: string; // HTTP/1.1 (OpenAI-style endpoints)
let h2base: string; // cleartext HTTP/2 (the AWS SDK's default transport)
let queue: ((res: Res) => void)[] = [];
let seen: Seen[] = [];
const closers: (() => Promise<void>)[] = [];

const handle = (req: IncomingMessage | Http2ServerRequest, res: Res) => {
  let body = '';
  req.on('data', (c: Buffer) => (body += c.toString()));
  req.on('end', () => {
    seen.push({ url: req.url, headers: req.headers as IncomingMessage['headers'], body });
    const h = queue.shift();
    if (!h) return void (res as ServerResponse).writeHead(500).end('{"message":"no handler"}');
    h(res);
  });
};

beforeAll(async () => {
  for (const [create, assign] of [
    [() => createHttp1(handle), (u: string) => (base = u)],
    [() => createHttp2(handle), (u: string) => (h2base = u)],
  ] as const) {
    const s = create();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    assign(`http://127.0.0.1:${(s.address() as AddressInfo).port}`);
    closers.push(() => new Promise((r) => s.close(() => r())));
  }
});
afterAll(async () => {
  for (const c of closers) await c();
});
beforeEach(() => {
  queue = [];
  seen = [];
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => (res: Res) =>
  void (res as ServerResponse).writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body)); // the HTTP/2 compat response has the same methods
const ask = { provider: 'bedrock', model: 'amazon.nova-lite-v1:0', messages: [{ role: 'user' as const, content: 'hi' }] };

describe('Bedrock adapter', () => {
  it('translates messages: system on top, tool results merged into one user turn, images as bytes', () => {
    const { system, messages } = toBedrock([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', mimeType: 'image/png', base64: Buffer.from('png!').toString('base64') }] },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 't1', type: 'function', function: { name: 'a', arguments: '{"x":1}' } },
          { id: 't2', type: 'function', function: { name: 'b', arguments: 'not json' } },
        ],
      },
      { role: 'tool', tool_call_id: 't1', content: 'one' },
      { role: 'tool', tool_call_id: 't2', content: '' },
    ]);
    expect(system).toEqual([{ text: 'Be brief.' }]);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[0].content?.[1]).toEqual({ image: { format: 'png', source: { bytes: Buffer.from('png!') } } });
    expect(messages[1].content).toEqual([
      { toolUse: { toolUseId: 't1', name: 'a', input: { x: 1 } } },
      { toolUse: { toolUseId: 't2', name: 'b', input: {} } },
    ]);
    expect(messages[2].content).toEqual([
      { toolResult: { toolUseId: 't1', content: [{ text: 'one' }] } },
      { toolResult: { toolUseId: 't2', content: [{ text: '(no output)' }] } }, // Converse rejects empty text
    ]);
  });

  it('sends a real Converse request with the Bedrock API key as bearer token, and reads text, tool calls and usage', async () => {
    queue.push(
      json(200, {
        output: { message: { role: 'assistant', content: [{ text: 'Hello' }, { toolUse: { toolUseId: 'u1', name: 'search', input: { q: 'x' } } }] } },
        stopReason: 'tool_use',
        usage: { inputTokens: 12, outputTokens: 7, totalTokens: 19 },
      }),
    );
    const p = new BedrockProvider({ region: 'us-east-1', endpoint: h2base, apiKey: 'bedrock-key-123' });
    const out = await p.chat({ ...ask, messages: [{ role: 'system', content: 'sys' }, ...ask.messages], tools: [{ name: 'search', description: 'd', parameters: { type: 'object', properties: {} } }] });
    expect(out).toEqual({ content: 'Hello', toolCalls: [{ id: 'u1', name: 'search', arguments: '{"q":"x"}' }], usage: { promptTokens: 12, completionTokens: 7 } });
    expect(seen[0].url).toBe('/model/amazon.nova-lite-v1%3A0/converse');
    expect(seen[0].headers.authorization).toBe('Bearer bedrock-key-123');
    const body = JSON.parse(seen[0].body) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(body.system).toEqual([{ text: 'sys' }]);
    expect(body.toolConfig.tools[0].toolSpec.name).toBe('search');
    expect(body.inferenceConfig.maxTokens).toBeGreaterThan(0);
  });

  it('signs requests with an IAM key pair when no API key is set', async () => {
    queue.push(json(200, { output: { message: { role: 'assistant', content: [{ text: 'ok' }] } }, usage: { inputTokens: 1, outputTokens: 1 } }));
    const p = new BedrockProvider({ region: 'eu-west-1', endpoint: h2base, accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' });
    await p.chat(ask);
    expect(seen[0].headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/eu-west-1\/bedrock\/aws4_request/);
  });

  it('streams text deltas and usage, and stops on a content filter', async () => {
    const stream = (events: object[]) => ({ send: async () => ({ stream: (async function* () { yield* events; })() }) });
    const run = async (events: object[]) => {
      const out = [];
      for await (const c of new BedrockProvider({ region: 'x' }, stream(events) as never).stream(ask, new AbortController().signal)) out.push(c);
      return out;
    };
    expect(await run([{ contentBlockDelta: { delta: { text: 'Hel' } } }, { contentBlockDelta: { delta: { text: 'lo' } } }, { metadata: { usage: { inputTokens: 4, outputTokens: 2 } } }])).toEqual([
      { delta: 'Hel' },
      { delta: 'lo' },
      { usage: { promptTokens: 4, completionTokens: 2 } },
    ]);
    await expect(run([{ messageStop: { stopReason: 'guardrail_intervened' } }])).rejects.toThrow('The model declined this request');
    await expect(run([{ throttlingException: { message: 'slow down' } }])).rejects.toThrow('rate limiting');
    await expect(run([{ modelStreamErrorException: { message: 'boom' } }])).rejects.toThrow('Amazon Bedrock stopped the answer');
  });

  it('rejected credentials name the provider and never echo provider text', async () => {
    queue.push(json(403, { message: 'The security token included in the request is invalid: AKIDLEAKED' }, { 'x-amzn-errortype': 'AccessDeniedException' }));
    const p = new BedrockProvider({ region: 'us-east-1', endpoint: h2base, apiKey: 'k' });
    await expect(p.chat(ask)).rejects.toThrow("Amazon Bedrock rejected the server's credentials");
    queue.push(json(403, { message: 'AKIDLEAKED' }, { 'x-amzn-errortype': 'AccessDeniedException' }));
    await expect(p.chat(ask)).rejects.not.toThrow(/AKIDLEAKED/);
  });

  it('maps throttling to 429 and an unknown model to a clear error', async () => {
    const p = new BedrockProvider({ region: 'us-east-1', endpoint: h2base, apiKey: 'k' });
    queue.push(json(404, { message: 'Could not resolve the foundation model' }, { 'x-amzn-errortype': 'ResourceNotFoundException' }));
    await expect(p.chat(ask)).rejects.toThrow('Amazon Bedrock does not know this model');
    // The SDK retries throttling itself (3 attempts), so queue enough responses.
    for (let i = 0; i < 3; i++) queue.push(json(429, { message: 'Too many requests' }, { 'x-amzn-errortype': 'ThrottlingException' }));
    await expect(p.chat(ask)).rejects.toThrow('Amazon Bedrock is rate limiting requests');
  }, 30_000);

  it('is only connected by explicit credentials, never by ambient AWS ones', async () => {
    process.env.AWS_ACCESS_KEY_ID = 'AMBIENT';
    process.env.AWS_SECRET_ACCESS_KEY = 'AMBIENT';
    try {
      const p = new BedrockProvider({ region: 'us-east-1' });
      expect(p.configured).toBe(false);
      await expect(p.chat(ask)).rejects.toThrow('Amazon Bedrock is not connected (BEDROCK_API_KEY or BEDROCK_ACCESS_KEY_ID is not set on the server)');
      expect(new BedrockProvider({ region: 'us-east-1', apiKey: 'k' }).configured).toBe(true);
      expect(new BedrockProvider({ region: 'us-east-1', accessKeyId: 'a', secretAccessKey: 'b' }).configured).toBe(true);
    } finally {
      delete process.env.AWS_ACCESS_KEY_ID;
      delete process.env.AWS_SECRET_ACCESS_KEY;
    }
  });

  it('has no embeddings or images', async () => {
    const p = new BedrockProvider({ region: 'us-east-1', apiKey: 'k' });
    await expect(p.embed()).rejects.toThrow('Amazon Bedrock models cannot create embeddings here');
    await expect(p.generateImage()).rejects.toThrow('Amazon Bedrock models cannot generate images here');
  });
});

describe('Vertex AI adapter', () => {
  it('builds the regional and global OpenAI-compatible endpoints', () => {
    expect(vertexBaseUrl('my-proj', 'us-central1')).toBe('https://us-central1-aiplatform.googleapis.com/v1/projects/my-proj/locations/us-central1/endpoints/openapi');
    expect(vertexBaseUrl('my-proj', 'global')).toBe('https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global/endpoints/openapi');
  });

  it('is connected only with both a project and a credentials file', () => {
    expect(vertexProvider({ location: 'us-central1' }).configured).toBe(false);
    expect(vertexProvider({ location: 'us-central1', projectId: 'p' }).configured).toBe(false);
    expect(vertexProvider({ location: 'us-central1', projectId: 'p', credentialsFile: 'C:/secrets/sa.json' }).configured).toBe(true);
  });

  it('sends a fresh Google access token as the bearer on every request', async () => {
    let n = 0;
    const p = new OpenAiCompatibleProvider({ id: 'vertex', baseUrl: base, keyName: 'x', getToken: async () => `ya29.token-${++n}` });
    for (let i = 0; i < 2; i++) queue.push(json(200, { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    await p.chat({ provider: 'vertex', model: 'google/gemini-2.5-flash', messages: [{ role: 'user', content: 'hi' }] });
    await p.chat({ provider: 'vertex', model: 'google/gemini-2.5-flash', messages: [{ role: 'user', content: 'hi' }] });
    expect(seen.map((s) => s.headers.authorization)).toEqual(['Bearer ya29.token-1', 'Bearer ya29.token-2']);
    expect(JSON.parse(seen[0].body).model).toBe('google/gemini-2.5-flash');
  });

  it('an unreadable credentials file is a clean "rejected credentials" error that never names the file', async () => {
    const p = vertexProvider({ location: 'us-central1', projectId: 'p', credentialsFile: 'C:/definitely/missing/sa-secret-name.json' });
    const err = await p.chat({ provider: 'vertex', model: 'google/gemini-2.5-flash', messages: [{ role: 'user', content: 'hi' }] }).catch((e: Error) => e);
    expect((err as Error).message).toBe("Google Vertex AI rejected the server's credentials");
  });
});
