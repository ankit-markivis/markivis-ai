import { Injectable } from '@nestjs/common';
import type { Prisma } from '@companyai/database';
import { PrismaService } from '../prisma/prisma.service';

type Db = Pick<PrismaService['db'], 'auditLog'>;

export interface AuditEntry {
  action: string;
  actor?: { id: string; organizationId: string } | null;
  organizationId?: string;
  target?: { type: string; id: string };
  /** Ids and changed field names only, never content, prompts or secrets. */
  detail?: Prisma.InputJsonValue;
  ip?: string;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Pass `db` (a transaction client) to make the audit row commit or roll back with the change it records. */
  async log(e: AuditEntry, db: Db = this.prisma.db): Promise<void> {
    await db.auditLog.create({
      data: {
        action: e.action,
        actorId: e.actor?.id ?? null,
        organizationId: e.organizationId ?? e.actor?.organizationId ?? null,
        targetType: e.target?.type,
        targetId: e.target?.id,
        detail: e.detail,
        ip: e.ip,
      },
    });
  }
}
