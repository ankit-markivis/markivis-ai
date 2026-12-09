import { HttpException, HttpStatus, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { LoginInput, Me } from '@companyai/shared';
import { AuditService } from '../audit/audit.service';
import { ENV, Env } from '../config/env';
import { RateLimiter } from '../http/rate-limit';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from './auth.types';
import { dummyHash, hashPassword, needsRehash, verifyPassword } from './password';
import { SessionService } from './session.service';

const INVALID = 'Invalid email or password';

@Injectable()
export class AuthService {
  // Per-account limit on top of the per-IP middleware: stops slow distributed guessing on one account.
  private readonly perEmail: RateLimiter;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    @Inject(ENV) env: Env,
  ) {
    this.perEmail = new RateLimiter(env.LOGIN_RATE_LIMIT_PER_MINUTE);
  }

  async login({ email, password }: LoginInput, ip?: string) {
    if (!this.perEmail.allow(email)) {
      throw new HttpException('Too many sign-in attempts. Wait a minute and try again.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const user = await this.prisma.db.user.findUnique({ where: { email } });
    // Always run one Argon2 verify so response time does not reveal whether the account exists.
    const ok = await verifyPassword(user?.passwordHash ?? (await dummyHash()), password);
    if (!user || !ok || user.status !== 'ACTIVE' || user.deletedAt) {
      // The attempted email is not stored: people sometimes type their password into it.
      await this.audit.log({
        action: 'auth.login_failed',
        actor: user ? { id: user.id, organizationId: user.organizationId } : null,
        detail: { reason: !user ? 'unknown_account' : !ok ? 'bad_password' : 'inactive' },
        ip,
      });
      throw new UnauthorizedException(INVALID);
    }

    const data: { lastLoginAt: Date; passwordHash?: string } = { lastLoginAt: new Date() };
    if (needsRehash(user.passwordHash)) data.passwordHash = await hashPassword(password);
    await this.prisma.db.user.update({ where: { id: user.id }, data });
    const session = await this.sessions.create(user.id);
    await this.audit.log({ action: 'auth.login', actor: user, ip });
    return session;
  }

  async logout(user: AuthUser | undefined, token: string | undefined) {
    await this.sessions.destroy(token);
    if (user) await this.audit.log({ action: 'auth.logout', actor: user });
  }

  async me(user: AuthUser): Promise<Me> {
    const links = await this.prisma.db.userDepartment.findMany({
      where: { userId: user.id, department: { deletedAt: null } },
      select: { department: { select: { id: true, key: true, name: true } } },
      orderBy: { department: { name: 'asc' } },
    });
    const { id, email, name, roles, permissions } = user;
    return { id, email, name, roles, permissions, departments: links.map((l) => l.department) };
  }

  /** Changes the password and signs out every other session of this user. */
  async changePassword(user: AuthUser, currentPassword: string, newPassword: string, currentToken: string | undefined) {
    const row = await this.prisma.db.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!(await verifyPassword(row.passwordHash, currentPassword))) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    await this.prisma.db.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(newPassword) } });
    await this.sessions.destroyAllForUser(user.id, currentToken);
    await this.audit.log({ action: 'auth.password_changed', actor: user, target: { type: 'user', id: user.id } });
  }
}
