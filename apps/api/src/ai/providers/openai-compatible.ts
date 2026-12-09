import { BadGatewayException } from '@nestjs/common';
import type { ChatMessage, ChatRequest, ChatResult, ImageRequest, ImageResult, StreamChunk } from '../model-gateway';
import { notConnected, postWithRetry, sseData, unsupported, type ProviderAdapter } from './common';

export interface OpenAiCompatibleConfig {
  id: string;
  baseUrl?: string;
  apiKey?: string;
  /** Short-lived bearer tokens (Google OAuth) instead of a static key. Called per request: the source caches and refreshes. */
  getToken?: () => Promise<string>;
  /** The setting an admin must set to connect this provider (named in errors, never its value). */
  keyName: string;
  /** Local servers often need no key: the base URL alone connects the provider. */
  keyOptional?: boolean;
  /** OpenAI's current API: max_completion_tokens, and no temperature (reasoning models reject it). */
  modernParams?: boolean;
  embedding?: 'openai' | 'hf-pipeline';
  images?: 'openai' | 'hf-inference';
  /** Hugging Face hf-inference base: `${base}/<model>` (feature extraction, text-to-image). */
  inferenceBaseUrl?: string;
}

type WireMessage = Record<string, unknown>;

/** OpenAI wire format; images become data URLs. */
export function toOpenAiMessages(messages: ChatMessage[]): WireMessage[] {
  return messages.map((m) =>
    m.role === 'user' && Array.isArray(m.content)
      ? { role: 'user', content: m.content.map((p) => (p.type === 'text' ? p : { type: 'image_url', image_url: { url: `data:${p.mimeType};base64,${p.base64}` } })) }
      : m,
  );
}

/** Hugging Face router, OpenAI, Gemini's OpenAI endpoint, LiteLLM, vLLM, Ollama... */
export class OpenAiCompatibleProvider implements ProviderAdapter {
  constructor(private readonly cfg: OpenAiCompatibleConfig) {}

  get configured() {
    return !!this.cfg.baseUrl && (this.cfg.keyOptional || !!this.cfg.apiKey || !!this.cfg.getToken);
  }

  private async headers(json = true): Promise<Record<string, string>> {
    if (!this.configured) throw notConnected(this.cfg.id, this.cfg.keyName);
    const token = this.cfg.getToken ? await this.cfg.getToken() : this.cfg.apiKey;
    return { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(json ? { 'content-type': 'application/json' } : {}) };
  }

  private async post(path: string, body: object, opts: { signal?: AbortSignal; timeoutMs: number; retries?: number }, base = this.cfg.baseUrl) {
    const headers = await this.headers();
    return postWithRetry(this.cfg.id, `${base}${path}`, { headers, body: JSON.stringify(body) }, opts);
  }

  private limits(maxTokens: number, temperature: number) {
    return this.cfg.modernParams ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens, temperature };
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const res = await this.post(
      '/chat/completions',
      {
        model: req.model,
        messages: toOpenAiMessages(req.messages),
        ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: 'function', function: t })), tool_choice: 'auto' } : {}),
        ...this.limits(1500, 0.2),
      },
      { timeoutMs: 90_000 },
    );
    const body = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
      usage?: { prompt_tokens: number; completion_tokens: number };
    } | null;
    const m = body?.choices?.[0]?.message;
    if (!m) throw new BadGatewayException('The model provider returned no answer');
    return {
      content: m.content ?? null,
      toolCalls: (m.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })),
      usage: body?.usage && { promptTokens: body.usage.prompt_tokens, completionTokens: body.usage.completion_tokens },
    };
  }

  async *stream(req: Omit<ChatRequest, 'tools'>, signal: AbortSignal): AsyncIterable<StreamChunk> {
    // No retries once streaming: a retried stream would repeat text the user already saw.
    const res = await this.post(
      '/chat/completions',
      { model: req.model, messages: toOpenAiMessages(req.messages), stream: true, stream_options: { include_usage: true }, ...this.limits(2000, 0.4) },
      { signal, timeoutMs: 180_000, retries: 1 },
    );
    for await (const data of sseData(res.body)) {
      if (data === '[DONE]') return;
      const chunk = JSON.parse(data) as { choices?: { delta?: { content?: string | null } }[]; usage?: { prompt_tokens: number; completion_tokens: number } | null };
      const text = chunk.choices?.[0]?.delta?.content;
      if (text) yield { delta: text };
      if (chunk.usage) yield { usage: { promptTokens: chunk.usage.prompt_tokens, completionTokens: chunk.usage.completion_tokens } };
    }
  }

  async embed(modelId: string, inputs: string[]): Promise<number[][]> {
    if (this.cfg.embedding === 'openai') {
      const res = await this.post('/embeddings', { model: modelId, input: inputs }, { timeoutMs: 60_000 });
      const body = (await res.json().catch(() => null)) as { data?: { index: number; embedding: number[] }[] } | null;
      if (!body?.data || body.data.length !== inputs.length) throw new BadGatewayException('The embedding model returned an unexpected response');
      return [...body.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    }
    if (this.cfg.embedding !== 'hf-pipeline') throw unsupported(this.cfg.id, 'create embeddings');
    // The router's OpenAI-compatible API has no embeddings route: use the hf-inference feature-extraction pipeline.
    const res = await this.post(`/${modelId.split(':')[0]}/pipeline/feature-extraction`, { inputs }, { timeoutMs: 60_000 }, this.cfg.inferenceBaseUrl);
    const body = (await res.json().catch(() => null)) as unknown;
    if (!Array.isArray(body) || body.length !== inputs.length) throw new BadGatewayException('The embedding model returned an unexpected response');
    // Sentence models return one vector per input; token-level models return a vector per token: mean-pool those.
    return body.map((v: unknown) => (Array.isArray(v) && Array.isArray(v[0]) ? meanPool(v as number[][]) : (v as number[])));
  }

  async generateImage(req: ImageRequest, signal: AbortSignal): Promise<ImageResult> {
    if (this.cfg.images === 'hf-inference') return this.hfImage(req, signal);
    if (this.cfg.images !== 'openai') throw unsupported(this.cfg.id, 'generate images');
    const size = openAiSize(req.width, req.height);
    let res: Response;
    if (req.source) {
      const form = new FormData();
      form.append('model', req.modelId);
      form.append('prompt', req.prompt);
      form.append('size', size);
      form.append('image', new Blob([new Uint8Array(req.source.bytes)], { type: req.source.mimeType }), `source.${req.source.mimeType.split('/')[1]}`);
      res = await postWithRetry(this.cfg.id, `${this.cfg.baseUrl}/images/edits`, { headers: await this.headers(false), body: form }, { signal, timeoutMs: 240_000, retries: 0 });
    } else {
      res = await this.post('/images/generations', { model: req.modelId, prompt: req.prompt, size, n: 1 }, { signal, timeoutMs: 240_000, retries: 0 });
    }
    const body = (await res.json().catch(() => null)) as { data?: { b64_json?: string }[] } | null;
    const b64 = body?.data?.[0]?.b64_json;
    // URL responses are not followed: fetching provider-chosen URLs from the server is an SSRF risk we do not need.
    if (!b64) throw new BadGatewayException('The image model returned no image (only base64 responses are supported)');
    return { bytes: Buffer.from(b64, 'base64'), mimeType: 'image/png' };
  }

  /** Hugging Face hf-inference text-to-image / image-to-image: the response body is the image itself. */
  private async hfImage(req: ImageRequest, signal: AbortSignal): Promise<ImageResult> {
    const parameters = {
      width: req.width,
      height: req.height,
      ...(req.negativePrompt ? { negative_prompt: req.negativePrompt } : {}),
      ...(req.seed !== undefined ? { seed: req.seed } : {}),
    };
    const body = req.source
      ? { inputs: req.source.bytes.toString('base64'), parameters: { ...parameters, prompt: req.prompt, strength: req.strength ?? 0.6 } }
      : { inputs: req.prompt, parameters };
    const res = await this.post(`/${req.modelId.split(':')[0]}`, body, { signal, timeoutMs: 240_000, retries: 0 }, this.cfg.inferenceBaseUrl);
    const type = res.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) throw new BadGatewayException('The image model returned no image');
    return { bytes: Buffer.from(await res.arrayBuffer()), mimeType: type.split(';')[0] };
  }
}

/** OpenAI image models take a few fixed sizes: pick the one with the closest shape. */
export function openAiSize(width: number, height: number): string {
  const r = width / height;
  return r > 1.15 ? '1536x1024' : r < 0.87 ? '1024x1536' : '1024x1024';
}

function meanPool(rows: number[][]): number[] {
  const out = new Array<number>(rows[0].length).fill(0);
  for (const r of rows) r.forEach((x, i) => (out[i] += x / rows.length));
  return out;
}
