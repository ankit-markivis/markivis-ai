import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { ENV, Env } from './config/env';
import { ipRateLimit, requestLog, securityHeaders } from './http/hardening';
import { AppLogger } from './http/logger';

export function configureApp(app: NestExpressApplication, env: Env) {
  app.disable('x-powered-by');
  // Only the local Next.js proxy (loopback) may set X-Forwarded-For.
  app.set('trust proxy', 'loopback');
  app.useBodyParser('json', { limit: '100kb' });
  app.use(requestLog(), securityHeaders());
  app.use('/auth/login', ipRateLimit(env.LOGIN_RATE_LIMIT_PER_MINUTE));
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, bufferLogs: true });
  app.enableShutdownHooks();
  const env = app.get<Env>(ENV);
  app.useLogger(new AppLogger(env.LOG_FORMAT ?? (env.NODE_ENV === 'production' ? 'json' : 'pretty')));
  configureApp(app, env);
  // The browser only talks to the web app, which proxies /api/* here (same origin): no CORS.
  await app.listen(env.API_PORT, '127.0.0.1');
  Logger.log(`API listening on http://127.0.0.1:${env.API_PORT}`, 'Bootstrap');
}

if (require.main === module) {
  bootstrap().catch((err) => {
    // loadEnv errors name variables only; never print the environment.
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
