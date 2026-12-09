import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PermissionKey, RoleKey } from '@companyai/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from './auth.types';

export const SESSION_COOKIE = 'sid';
export const IDLE_TIMEOUT_MS = 8 * 60 * 60 * 1000;
export const ABSOLUTE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 60 * 1000;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

@Injectable()
export class SessionService {
  constructor(private readonly prisma: PrismaService) {}

  /** Returns the raw token (only ever sent in the cookie); the DB keeps its SHA-256. */
  async create(userId: string): Promise<{ token: string; expiresAt: Date }> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + ABSOLUTE_TIMEOUT_MS);
    await this.prisma.db.session.create({ data: { userId, tokenHash: hashToken(token), expiresAt } });
    return { token, expiresAt };
  }

  /** Valid session + ACTIVE, non-deleted user, or null. Expired sessions are deleted on sight. */
  async resolve(token: string | undefined): Promise<AuthUser | null> {
    if (!token || token.length > 128) return null;
    const session = await this.prisma.db.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        user: { include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } } },
      },
    });
    if (!session) return null;

    const now = Date.now();
    const idleExpired = session.lastSeenAt.getTime() + IDLE_TIMEOUT_MS < now;
    if (session.expiresAt.getTime() <= now || idleExpired) {
      await this.prisma.db.session.deleteMany({ where: { id: session.id } });
      return null;
    }
    const { user } = session;
    if (user.status !== 'ACTIVE' || user.deletedAt) return null;

    if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.prisma.db.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } });
    }
    const permissions = new Set<PermissionKey>();
    for (const r of user.roles) for (const p of r.role.permissions) permissions.add(p.permission.key as PermissionKey);
    return {
      id: user.id,
      organizationId: user.organizationId,
      email: user.email,
      name: user.name,
      roles: user.roles.map((r) => r.role.key as RoleKey),
      permissions: [...permissions],
    };
  }

  async destroy(token: string | undefined): Promise<void> {
    if (token) await this.prisma.db.session.deleteMany({ where: { tokenHash: hashToken(token) } });
  }

  /** Signs a user out everywhere (optionally keeping one session): status/role changes take effect immediately. */
  async destroyAllForUser(userId: string, keepToken?: string): Promise<void> {
    await this.prisma.db.session.deleteMany({
      where: { userId, ...(keepToken ? { tokenHash: { not: hashToken(keepToken) } } : {}) },
    });
  }
}
