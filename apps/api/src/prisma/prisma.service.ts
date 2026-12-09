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
