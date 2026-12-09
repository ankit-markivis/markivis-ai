import { Inject, Injectable } from '@nestjs/common';
import { MODEL_PROVIDERS, PROVIDER_CAPABILITIES, PROVIDER_LABEL, type ModelProvider, type ProviderStatus } from '@companyai/shared';
import { ENV, type Env } from '../config/env';
import { AnthropicProvider } from './providers/anthropic';
import { BedrockProvider } from './providers/bedrock';
import { notConnected, type ProviderAdapter } from './providers/common';
import { OpenAiCompatibleProvider } from './providers/openai-compatible';
import { vertexProvider } from './providers/vertex';

/** OpenAI-style chat messages: the app's neutral format. Adapters translate to their provider's wire format. */
export type ContentPart = { type: 'text'; text: string } | { type: 'image'; mimeType: string; base64: string };

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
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

export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export interface ChatRequest {
  /** Provider of the registered model (ai_models.provider). Never switched silently: a disconnected provider is an error. */
  provider: string;
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
}

export interface ChatResult {
  content: string | null;
  toolCalls: ToolCall[];
  usage?: Usage;
}

export type StreamChunk = { delta: string } | { usage: Usage };

export interface ModelRef {
  provider: string;
  modelId: string;
}

export interface ImageRequest extends ModelRef {
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  /** Image-to-image: the source image (PNG/JPEG/WebP bytes). */
  source?: { bytes: Buffer; mimeType: string };
  /** How far image-to-image may move from the source, 0..1. */
  strength?: number;
  seed?: number;
}

export interface ImageResult {
  bytes: Buffer;
  mimeType: string;
}

/** The only way the app talks to a model provider. Tests replace it with a scripted fake. */
export abstract class ModelGateway {
  /** At least one provider is configured. */
  abstract readonly connected: boolean;
  /** This provider is configured. Fakes may ignore the provider. */
  isConnected(provider: string): boolean {
    void provider;
    return this.connected;
  }
  providers(): ProviderStatus[] {
    return MODEL_PROVIDERS.map((id) => ({ id, label: PROVIDER_LABEL[id], configured: this.isConnected(id), capabilities: PROVIDER_CAPABILITIES[id] }));
  }
  abstract chat(req: ChatRequest): Promise<ChatResult>;
  /** Streams answer text. Aborting `signal` stops the upstream request. */
  abstract stream(req: Omit<ChatRequest, 'tools'>, signal: AbortSignal): AsyncIterable<StreamChunk>;
  /** One vector per input text (not normalized). */
  abstract embed(model: ModelRef, inputs: string[]): Promise<number[][]>;
  abstract generateImage(req: ImageRequest, signal: AbortSignal): Promise<ImageResult>;
}

/** Routes each call to the adapter of the model's provider. */
@Injectable()
export class RoutingGateway extends ModelGateway {
  private readonly adapters: Record<ModelProvider, ProviderAdapter>;

  constructor(@Inject(ENV) env: Env) {
    super();
    this.adapters = {
      huggingface: new OpenAiCompatibleProvider({
        id: 'huggingface',
        baseUrl: env.MODEL_GATEWAY_BASE_URL,
        apiKey: env.HF_TOKEN,
        keyName: 'HF_TOKEN',
        embedding: 'hf-pipeline',
        images: 'hf-inference',
        inferenceBaseUrl: env.EMBEDDING_BASE_URL,
      }),
      openai: new OpenAiCompatibleProvider({ id: 'openai', baseUrl: env.OPENAI_BASE_URL, apiKey: env.OPENAI_API_KEY, keyName: 'OPENAI_API_KEY', modernParams: true, embedding: 'openai', images: 'openai' }),
      gemini: new OpenAiCompatibleProvider({ id: 'gemini', baseUrl: env.GEMINI_BASE_URL, apiKey: env.GEMINI_API_KEY, keyName: 'GEMINI_API_KEY', embedding: 'openai' }),
      openai_compatible: new OpenAiCompatibleProvider({
        id: 'openai_compatible',
        baseUrl: env.OPENAI_COMPATIBLE_BASE_URL,
        apiKey: env.OPENAI_COMPATIBLE_API_KEY,
        keyName: 'OPENAI_COMPATIBLE_BASE_URL',
        keyOptional: true,
        embedding: 'openai',
        images: 'openai',
      }),
      anthropic: new AnthropicProvider(env.ANTHROPIC_API_KEY, env.ANTHROPIC_BASE_URL),
      bedrock: new BedrockProvider({
        region: env.BEDROCK_REGION,
        endpoint: env.BEDROCK_ENDPOINT,
        apiKey: env.BEDROCK_API_KEY,
        accessKeyId: env.BEDROCK_ACCESS_KEY_ID,
        secretAccessKey: env.BEDROCK_SECRET_ACCESS_KEY,
        sessionToken: env.BEDROCK_SESSION_TOKEN,
      }),
      vertex: vertexProvider({ projectId: env.VERTEX_PROJECT_ID, location: env.VERTEX_LOCATION, credentialsFile: env.VERTEX_CREDENTIALS_FILE }),
    };
  }

  get connected() {
    return Object.values(this.adapters).some((a) => a.configured);
  }

  override isConnected(provider: string) {
    return !!this.adapters[provider as ModelProvider]?.configured;
  }

  private adapter(provider: string): ProviderAdapter {
    const a = this.adapters[provider as ModelProvider];
    if (!a) throw notConnected(provider);
    return a;
  }

  chat(req: ChatRequest) {
    return this.adapter(req.provider).chat(req);
  }
  stream(req: Omit<ChatRequest, 'tools'>, signal: AbortSignal) {
    return this.adapter(req.provider).stream(req, signal);
  }
  embed(model: ModelRef, inputs: string[]) {
    return this.adapter(model.provider).embed(model.modelId, inputs);
  }
  generateImage(req: ImageRequest, signal: AbortSignal) {
    return this.adapter(req.provider).generateImage(req, signal);
  }
}
