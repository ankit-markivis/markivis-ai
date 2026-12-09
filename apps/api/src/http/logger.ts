import { ConsoleLogger, type LogLevel } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';

/** The current request's id, available to every log line written while handling it (streams and jobs started by it included). */
export const requestContext = new AsyncLocalStorage<{ requestId: string }>();

const SECRET_PATTERNS: [RegExp, string][] = [
  [/\b(hf_|sk-|sk-ant-|AIza)[A-Za-z0-9_-]{10,}/g, '[redacted]'],
  [/((?:api[_-]?key|token|password|secret|authorization|cookie)\\?["']?\s*[:=]\s*\\?["']?)(?:(?:Bearer|Basic)\s+)?[^\s"',}\\]+/gi, '$1[redacted]'],
  [/\b(Bearer|Basic)\s+(?!\[redacted\])[^\s"',]+/gi, '$1 [redacted]'],
  [/(postgres(?:ql)?:\/\/[^:/\s]+:)[^@\s]+@/gi, '$1[redacted]@'],
];

/** Safety net only: code must not log secrets or content in the first place. */
export function redact(text: string): string {
  return SECRET_PATTERNS.reduce((s, [re, to]) => s.replace(re, to), text);
}

/**
 * Nest's logger with the request id attached and secret-looking values masked.
 * JSON (one object per line, for CloudWatch and similar) unless LOG_FORMAT=pretty.
 */
export class AppLogger extends ConsoleLogger {
  constructor(format: 'json' | 'pretty') {
    super({ json: format === 'json', colors: format === 'pretty' });
  }

  protected override getJsonLogObject(message: unknown, options: Parameters<ConsoleLogger['getJsonLogObject']>[1]) {
    const requestId = requestContext.getStore()?.requestId;
    return { ...super.getJsonLogObject(message, options), ...(requestId ? { requestId } : {}) };
  }

  protected override stringifyJsonLogObject(logObject: Record<string, unknown>): string {
    return redact(super.stringifyJsonLogObject(logObject));
  }

  protected override formatMessage(logLevel: LogLevel, message: unknown, pidMessage: string, formattedLogLevel: string, contextMessage: string, timestampDiff: string): string {
    const requestId = requestContext.getStore()?.requestId;
    return redact(super.formatMessage(logLevel, message, pidMessage, formattedLogLevel, `${contextMessage}${requestId ? `[${requestId.slice(0, 8)}] ` : ''}`, timestampDiff));
  }
}
