import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { createPrismaClient, PrismaClient } from '@companyai/database';
import { ENV, Env } from '../config/env';

/** Owns the single Prisma client. Connects lazily on first query. */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly db: PrismaClient;

  constructor(@Inject(ENV) env: Env) {
    this.db = createPrismaClient(env.DATABASE_URL);
  }

  async onModuleDestroy() {
    await this.db.$disconnect();
  }
}

/** For Prisma contains/startsWith filters on user input: Prisma passes LIKE wildcards through, so % and _ would match anything. */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, '\\$&');
