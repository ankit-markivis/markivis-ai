import Anthropic from '@anthropic-ai/sdk';
import { BadGatewayException, GatewayTimeoutException } from '@nestjs/common';
import type { ChatMessage, ChatRequest, ChatResult, StreamChunk } from '../model-gateway';
import { notConnected, providerError, unsupported, type ProviderAdapter } from './common';

type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

/** Neutral (OpenAI-style) messages to the Messages API: system goes top-level, tool results become user tool_result blocks. */
export function toAnthropic(messages: ChatMessage[]): { system: string; messages: Anthropic.MessageParam[] } {
  const system: string[] = [];
  const out: Anthropic.MessageParam[] = [];
  const push = (role: 'user' | 'assistant', blocks: Anthropic.ContentBlockParam[]) => {
    const last = out[out.length - 1];
    // Consecutive same-role turns merge (parallel tool results must share one user message).
    if (last?.role === role && Array.isArray(last.content)) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') system.push(m.content);
    else if (m.role === 'user')
      push(
        'user',
        typeof m.content === 'string'
          ? [{ type: 'text', text: m.content }]
          : m.content.map((p): Anthropic.ContentBlockParam =>
              p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image', source: { type: 'base64', media_type: p.mimeType as ImageMime, data: p.base64 } },
            ),
      );
    else if (m.role === 'assistant')
      push('assistant', [
        ...(m.content ? [{ type: 'text' as const, text: m.content }] : []),
        ...(m.tool_calls ?? []).map((c): Anthropic.ToolUseBlockParam => ({ type: 'tool_use', id: c.id, name: c.function.name, input: safeJson(c.function.arguments) })),
      ]);
    else push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content }]);
  }
  return { system: system.join('\n\n'), messages: out };
}

function safeJson(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export class AnthropicProvider implements ProviderAdapter {
  private readonly client?: Anthropic;

  constructor(apiKey?: string, baseURL?: string) {
    // Only with an explicit key: the SDK would otherwise fall back to ambient credentials on the machine.
    if (apiKey) this.client = new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}), maxRetries: 2 });
  }

  get configured() {
    return !!this.client;
  }

  private get api(): Anthropic {
    if (!this.client) throw notConnected('anthropic', 'ANTHROPIC_API_KEY');
    return this.client;
  }

  private fail(e: unknown, signal?: AbortSignal): never {
    if (signal?.aborted) throw e;
    if (e instanceof Anthropic.APIConnectionTimeoutError) throw new GatewayTimeoutException('Anthropic took too long to answer');
    if (e instanceof Anthropic.APIError && e.status) throw providerError('anthropic', e.status, (e.error as { error?: { message?: string } } | undefined)?.error?.message);
    if (e instanceof Anthropic.APIError) throw new BadGatewayException('Anthropic did not respond');
    throw e;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const { system, messages } = toAnthropic(req.messages);
    let res: Anthropic.Message;
    try {
      res = await this.api.messages.create(
        {
          model: req.model,
          max_tokens: 16000,
          ...(system ? { system } : {}),
          messages,
          ...(req.tools?.length ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema })) } : {}),
        },
        { timeout: 120_000 },
      );
    } catch (e) {
      this.fail(e);
    }
    if (res.stop_reason === 'refusal') throw new BadGatewayException('The model declined this request');
    const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    return {
      content: text || null,
      toolCalls: res.content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, arguments: JSON.stringify(b.input) }] : [])),
      usage: { promptTokens: res.usage.input_tokens, completionTokens: res.usage.output_tokens },
    };
  }

  async *stream(req: Omit<ChatRequest, 'tools'>, signal: AbortSignal): AsyncIterable<StreamChunk> {
    const { system, messages } = toAnthropic(req.messages);
    try {
      const stream = this.api.messages.stream({ model: req.model, max_tokens: 16000, ...(system ? { system } : {}), messages }, { signal, timeout: 180_000 });
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield { delta: event.delta.text };
      }
      const final = await stream.finalMessage();
      if (final.stop_reason === 'refusal') throw new BadGatewayException('The model declined this request');
      yield { usage: { promptTokens: final.usage.input_tokens, completionTokens: final.usage.output_tokens } };
    } catch (e) {
      this.fail(e, signal);
    }
  }

  embed(): Promise<number[][]> {
    return Promise.reject(unsupported('anthropic', 'create embeddings'));
  }

  generateImage(): Promise<never> {
    return Promise.reject(unsupported('anthropic', 'generate images'));
  }
}
