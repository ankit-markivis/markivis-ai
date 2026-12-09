import { BadGatewayException, GatewayTimeoutException, HttpException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { PROVIDER_LABEL, type ModelProvider } from '@companyai/shared';
import type { ChatRequest, ChatResult, ImageRequest, ImageResult, StreamChunk } from '../model-gateway';
import { redact } from '../../http/logger';

/** One provider's wire protocol. Errors leave adapters already normalized (see providerError). */
export interface ProviderAdapter {
  readonly configured: boolean;
  chat(req: ChatRequest): Promise<ChatResult>;
  stream(req: Omit<ChatRequest, 'tools'>, signal: AbortSignal): AsyncIterable<StreamChunk>;
  embed(modelId: string, inputs: string[]): Promise<number[][]>;
  generateImage(req: ImageRequest, signal: AbortSignal): Promise<ImageResult>;
}

export const label = (p: string) => PROVIDER_LABEL[p as ModelProvider] ?? p;

export function notConnected(provider: string, setting?: string) {
  return new ServiceUnavailableException(`${label(provider)} is not connected${setting ? ` (${setting} is not set on the server)` : ''}`);
}

export function unsupported(provider: string, what: string) {
  return new BadGatewayException(`${label(provider)} models cannot ${what} here`);
}

/**
 * Maps an upstream failure to one of a few app errors. Users see these messages, so provider text is trimmed and
 * redacted, and auth failures carry none at all (providers echo part of a rejected key there).
 */
export function providerError(provider: string, status: number, detail?: string): HttpException {
  const who = label(provider);
  const msg = detail ? `: ${redact(detail.replace(/\s+/g, ' ')).slice(0, 200)}` : '';
  if (status === 401 || status === 403) return new ServiceUnavailableException(`${who} rejected the server's credentials`);
  if (status === 429) return new HttpException(`${who} is rate limiting requests. Try again shortly${msg}`, HttpStatus.TOO_MANY_REQUESTS);
  if (status === 404) return new BadGatewayException(`${who} does not know this model${msg}`);
  if (status === 408 || status === 504) return new GatewayTimeoutException(`${who} took too long to answer`);
  return new BadGatewayException(`Model provider error ${status}${msg}`);
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504, 529]);
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

/**
 * POST with a timeout and up to `retries` retries on network errors and 408/429/5xx (respecting Retry-After, capped at 8 s).
 * Only the request is retried, never a stream that already started. Aborts by the caller are rethrown as is.
 */
export async function postWithRetry(
  provider: string,
  url: string,
  init: { headers: Record<string, string>; body: string | FormData },
  opts: { signal?: AbortSignal; timeoutMs: number; retries?: number },
): Promise<Response> {
  const retries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(opts.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers: init.headers, body: init.body, signal });
    } catch (e) {
      if (opts.signal?.aborted) throw e; // the caller stopped it
      if (attempt < retries) {
        await sleep(400 * 2 ** attempt, opts.signal);
        continue;
      }
      if (timeout.aborted) throw new GatewayTimeoutException(`${label(provider)} took too long to answer`);
      throw new BadGatewayException(`${label(provider)} did not respond`);
    }
    if (res.ok) return res;
    if (RETRYABLE.has(res.status) && attempt < retries) {
      const after = Number(res.headers.get('retry-after'));
      await res.body?.cancel().catch(() => undefined);
      await sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 8000) : 400 * 2 ** attempt, opts.signal);
      continue;
    }
    const err = (await res.json().catch(() => null)) as { error?: string | { message?: string } } | null;
    throw providerError(provider, res.status, typeof err?.error === 'string' ? err.error : err?.error?.message);
  }
}

/** Reads `data:` lines of a server-sent event stream. */
export async function* sseData(body: ReadableStream<Uint8Array> | null): AsyncGenerator<string> {
  if (!body) return;
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
}
