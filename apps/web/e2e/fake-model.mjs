// Stand-in for the Hugging Face router during E2E only: an OpenAI-compatible /v1/chat/completions on 127.0.0.1:3199.
// Deterministic: 'called "<name>"' in the last user message -> propose create_project; after a tool result -> a short reply.
import { createServer } from 'node:http';

const TOKEN = 'e2e-fake-token';
const reply = (message) => ({ choices: [{ message }] });

createServer(async (req, res) => {
  if (req.url === '/health') return res.end('ok');
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end();
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end(JSON.stringify({ error: 'bad token' }));
  let body = '';
  for await (const chunk of req) body += chunk;
  const { messages, stream } = JSON.parse(body);
  const last = messages.at(-1);
  if (stream) {
    // Team chat: word by word; "long" in the message -> a slow answer so the E2E can press Stop.
    const long = /long/i.test(last.content);
    const cites = messages[0].content.includes('<document n="1"');
    const words = (long ? 'This is a deliberately slow answer. '.repeat(20) : cites ? 'The project file covers this [1].' : 'Hello from the fake model.').split(/(?<= )/);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    let closed = false;
    res.on('close', () => (closed = true));
    for (const w of words) {
      if (closed) return;
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, long ? 200 : 20));
    }
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: words.length } })}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  let out;
  if (last.role === 'tool') out = reply({ role: 'assistant', content: 'I prepared the change. Please review and confirm it.' });
  else {
    const name = /called "([^"]+)"/.exec(last.content)?.[1];
    out = name
      ? reply({ role: 'assistant', content: null, tool_calls: [{ id: `call_${Date.now()}`, type: 'function', function: { name: 'create_project', arguments: JSON.stringify({ name, kind: 'INTERNAL' }) } }] })
      : reply({ role: 'assistant', content: 'OK' });
  }
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
}).listen(3199, '127.0.0.1');
