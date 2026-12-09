import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
  type ContentBlock,
  type ConverseCommandInput,
  type ConverseStreamOutput,
  type Message,
  type SystemContentBlock,
  type ToolUseBlock,
} from '@aws-sdk/client-bedrock-runtime';
import { BadGatewayException, GatewayTimeoutException, HttpException } from '@nestjs/common';
import type { ChatMessage, ChatRequest, ChatResult, StreamChunk } from '../model-gateway';
import { notConnected, providerError, unsupported, type ProviderAdapter } from './common';

export interface BedrockConfig {
  region: string;
  /** Only for VPC endpoints, gateways and tests. Leave unset for the regional AWS endpoint. */
  endpoint?: string;
  /** Bedrock API key (bearer token). */
  apiKey?: string;
  /** Or an IAM access key pair. */
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
}

type Sender = Pick<BedrockRuntimeClient, 'send'>;
type ImageFormat = 'png' | 'jpeg' | 'webp' | 'gif';

const DECLINED = new Set(['content_filtered', 'guardrail_intervened']);
const MAX_TOKENS = 4096; // fits the smallest output limit among common Bedrock models

/** Neutral (OpenAI-style) messages to the Converse API: system goes top-level, tool results become user toolResult blocks. */
export function toBedrock(messages: ChatMessage[]): { system: SystemContentBlock[]; messages: Message[] } {
  const system: SystemContentBlock[] = [];
  const out: Message[] = [];
  const push = (role: 'user' | 'assistant', blocks: ContentBlock[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    // Converse needs alternating roles: consecutive same-role turns merge (parallel tool results share one user message).
    if (last?.role === role) last.content = [...(last.content ?? []), ...blocks];
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') system.push({ text: m.content });
    else if (m.role === 'user')
      push(
        'user',
        typeof m.content === 'string'
          ? [{ text: m.content }]
          : m.content.map((p): ContentBlock =>
              p.type === 'text' ? { text: p.text } : { image: { format: p.mimeType.split('/')[1] as ImageFormat, source: { bytes: Buffer.from(p.base64, 'base64') } } },
            ),
      );
    else if (m.role === 'assistant')
      push('assistant', [
        ...(m.content ? [{ text: m.content }] : []),
        ...(m.tool_calls ?? []).map((c): ContentBlock => ({ toolUse: { toolUseId: c.id, name: c.function.name, input: safeJson(c.function.arguments) as ToolUseBlock['input'] } })),
      ]);
    // Converse rejects an empty text block, so an empty tool output is sent as a short placeholder.
    else push('user', [{ toolResult: { toolUseId: m.tool_call_id, content: [{ text: m.content || '(no output)' }] } }]);
  }
  return { system, messages: out };
}

function safeJson(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Amazon Bedrock through the Converse API: one request shape for every model family (Claude, Llama, Nova, Mistral...). */
export class BedrockProvider implements ProviderAdapter {
  private readonly client?: Sender;

  /** `client` is only for tests. */
  constructor(cfg: BedrockConfig, client?: Sender) {
    if (client) this.client = client;
    else if (cfg.apiKey) {
      // Only explicit credentials: the SDK would otherwise fall back to whatever is on this machine (env, profiles, roles).
      this.client = new BedrockRuntimeClient({ region: cfg.region, endpoint: cfg.endpoint, token: { token: cfg.apiKey }, authSchemePreference: ['httpBearerAuth'], maxAttempts: 3 });
    } else if (cfg.accessKeyId && cfg.secretAccessKey) {
      this.client = new BedrockRuntimeClient({
        region: cfg.region,
        endpoint: cfg.endpoint,
        credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, ...(cfg.sessionToken ? { sessionToken: cfg.sessionToken } : {}) },
        maxAttempts: 3,
      });
    }
  }

  get configured() {
    return !!this.client;
  }

  private get api(): Sender {
    if (!this.client) throw notConnected('bedrock', 'BEDROCK_API_KEY or BEDROCK_ACCESS_KEY_ID');
    return this.client;
  }

  private fail(e: unknown, signal?: AbortSignal): never {
    if (signal?.aborted) throw e;
    const err = e as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
    if (err.name === 'TimeoutError' || err.name === 'AbortError') throw new GatewayTimeoutException('Amazon Bedrock took too long to answer');
    if (err.$metadata?.httpStatusCode) throw providerError('bedrock', err.$metadata.httpStatusCode, err.message);
    if (/ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/.test(`${(e as { code?: string }).code ?? ''}${err.message ?? ''}`)) throw new BadGatewayException('Amazon Bedrock did not respond');
    throw e;
  }

  private input(req: Omit<ChatRequest, 'tools'>, tools?: ChatRequest['tools']): ConverseCommandInput {
    const { system, messages } = toBedrock(req.messages);
    return {
      modelId: req.model,
      messages,
      ...(system.length ? { system } : {}),
      inferenceConfig: { maxTokens: MAX_TOKENS },
      ...(tools?.length ? { toolConfig: { tools: tools.map((t) => ({ toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.parameters as never } } })) } } : {}),
    };
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const signal = AbortSignal.timeout(120_000);
    let res;
    try {
      res = await this.api.send(new ConverseCommand(this.input(req, req.tools)), { abortSignal: signal });
    } catch (e) {
      this.fail(e);
    }
    if (res.stopReason && DECLINED.has(res.stopReason)) throw new BadGatewayException('The model declined this request');
    const blocks = res.output?.message?.content ?? [];
    const text = blocks.flatMap((b) => (b.text ? [b.text] : [])).join('');
    return {
      content: text || null,
      toolCalls: blocks.flatMap((b) => (b.toolUse ? [{ id: b.toolUse.toolUseId ?? '', name: b.toolUse.name ?? '', arguments: JSON.stringify(b.toolUse.input ?? {}) }] : [])),
      usage: res.usage && { promptTokens: res.usage.inputTokens ?? 0, completionTokens: res.usage.outputTokens ?? 0 },
    };
  }

  async *stream(req: Omit<ChatRequest, 'tools'>, signal: AbortSignal): AsyncIterable<StreamChunk> {
    const abortSignal = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
    try {
      const res = await this.api.send(new ConverseStreamCommand(this.input(req)), { abortSignal });
      for await (const ev of (res.stream ?? []) as AsyncIterable<ConverseStreamOutput>) {
        if (ev.contentBlockDelta?.delta?.text) yield { delta: ev.contentBlockDelta.delta.text };
        if (ev.messageStop?.stopReason && DECLINED.has(ev.messageStop.stopReason)) throw new BadGatewayException('The model declined this request');
        if (ev.metadata?.usage) yield { usage: { promptTokens: ev.metadata.usage.inputTokens ?? 0, completionTokens: ev.metadata.usage.outputTokens ?? 0 } };
        if (ev.throttlingException) throw providerError('bedrock', 429);
        if (ev.internalServerException || ev.modelStreamErrorException || ev.serviceUnavailableException || ev.validationException) throw new BadGatewayException('Amazon Bedrock stopped the answer');
      }
    } catch (e) {
      if (e instanceof HttpException) throw e; // already one of our normalized errors
      this.fail(e, signal);
    }
  }

  embed(): Promise<number[][]> {
    return Promise.reject(unsupported('bedrock', 'create embeddings'));
  }

  generateImage(): Promise<never> {
    return Promise.reject(unsupported('bedrock', 'generate images'));
  }
}
