import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { requestContext } from './logger';
import { RateLimiter } from './rate-limit';

/** The API only serves JSON to our own web proxy: lock the response down accordingly. */
export function securityHeaders(): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'no-store'); // responses are per-user
    next();
  };
}

/** Per-IP limit on public sign-in. `req.ip` honours `trust proxy` (loopback web proxy only). */
export function ipRateLimit(limit: number): RequestHandler {
  const limiter = new RateLimiter(limit);
  return (req: Request, res: Response, next: NextFunction) => {
    if (limiter.allow(req.ip ?? 'unknown')) return next();
    res.status(429).json({ statusCode: 429, message: 'Too many sign-in attempts. Wait a minute and try again.' });
  };
}

/**
 * One line per request: method, path without query, status, duration, request id. Never headers, cookies or bodies.
 * The id comes from the web proxy when it sent a well-formed one, so both sides log the same id.
 */
export function requestLog(logger = new Logger('http')): RequestHandler {
  return (req, res, next) => {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    const started = Date.now();
    const path = (req.originalUrl ?? req.path).split('?')[0];
    res.setHeader('X-Request-Id', id);
    res.on('finish', () => {
      if (path.startsWith('/health')) return;
      requestContext.run({ requestId: id }, () => logger.log({ method: req.method, path, status: res.statusCode, ms: Date.now() - started }));
    });
    requestContext.run({ requestId: id }, next);
  };
}
