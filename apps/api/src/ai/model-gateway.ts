import { BadGatewayException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ENV, type Env } from '../config/env';

/** OpenAI-compatible chat messages: what the Hugging Face router (and later LiteLLM) speak. */
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string; // raw JSON from the model: untrusted, validated by the caller
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
}

export interface ChatResult {
  content: string | null;
  toolCalls: ToolCall[];
}

export type StreamChunk = { delta: string } | { usage: { promptTokens: number; completionTokens: number } };

/** The only way the app talks to a model provider. Tests replace it with a scripted fake. */
export abstract class ModelGateway {
  abstract readonly connected: boolean;
  abstract chat(req: ChatRequest): Promise<ChatResult>;
  /** Streams answer text. Aborting `signal` stops the upstream request. */
  abstract stream(req: Omit<ChatRequest, 'tools'>, signal: AbortSignal): AsyncIterable<StreamChunk>;
  /** One vector per input text (not normalized). */
  abstract embed(model: string, inputs: string[]): Promise<number[][]>;
}

@Injectable()
export class HfRouterGateway extends ModelGateway {
  constructor(@Inject(ENV) private readonly env: Env) {
    super();
  }

  get connected() {
    return !!this.env.HF_TOKEN;
  }

  private async post(body: object, signal: AbortSignal, url = `${this.env.MODEL_GATEWAY_BASE_URL}/chat/completions`): Promise<Response> {
    if (!this.env.HF_TOKEN) throw new ServiceUnavailableException('The model provider is not connected (HF_TOKEN is not set on the server)');
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.env.HF_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (signal.aborted && (signal.reason as Error)?.name === 'AbortError') throw e;
      throw new BadGatewayException('The model provider did not respond');
    }
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: string | { message?: string } } | null;
      const msg = typeof err?.error === 'string' ? err.error : err?.error?.message;
      throw new BadGatewayException(`Model provider error ${res.status}${msg ? `: ${msg.slice(0, 200)}` : ''}`);
    }
    return res;
  }

  async *stream(req: Omit<ChatRequest, 'tools'>, signal: AbortSignal): AsyncIterable<StreamChunk> {
    const res = await this.post(
      { model: req.model, messages: req.messages, stream: true, stream_options: { include_usage: true }, temperature: 0.4, max_tokens: 2000 },
      AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
    );
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(bytes, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        const chunk = JSON.parse(data) as { choices?: { delta?: { content?: string | null } }[]; usage?: { prompt_tokens: number; completion_tokens: number } | null };
        const text = chunk.choices?.[0]?.delta?.content;
        if (text) yield { delta: text };
        if (chunk.usage) yield { usage: { promptTokens: chunk.usage.prompt_tokens, completionTokens: chunk.usage.completion_tokens } };
      }
    }
  }

  async embed(model: string, inputs: string[]): Promise<number[][]> {
    // Hugging Face feature-extraction pipeline; the base URL is configurable because the router's embedding route is not part of its OpenAI-compatible API.
    const res = await this.post({ inputs }, AbortSignal.timeout(60_000), `${this.env.EMBEDDING_BASE_URL}/${model.split(':')[0]}/pipeline/feature-extraction`);
    const body = (await res.json().catch(() => null)) as unknown;
    if (!Array.isArray(body) || body.length !== inputs.length) throw new BadGatewayException('The embedding model returned an unexpected response');
    // Sentence models return one vector per input; token-level models return a vector per token: mean-pool those.
    return body.map((v: unknown) => (Array.isArray(v) && Array.isArray(v[0]) ? meanPool(v as number[][]) : (v as number[])));
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const res = await this.post(
      {
        model: req.model,
        messages: req.messages,
        ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: 'function', function: t })), tool_choice: 'auto' } : {}),
        temperature: 0.2,
        max_tokens: 1500,
      },
      AbortSignal.timeout(90_000),
    );
    const body = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
    } | null;
    const m = body?.choices?.[0]?.message;
    if (!m) throw new BadGatewayException('The model provider returned no answer');
    return {
      content: m.content ?? null,
      toolCalls: (m.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })),
    };
  }
}

function meanPool(rows: number[][]): number[] {
  const out = new Array<number>(rows[0].length).fill(0);
  for (const r of rows) r.forEach((x, i) => (out[i] += x / rows.length));
  return out;
}
