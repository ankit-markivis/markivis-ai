import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PermissionKey } from '@companyai/shared';
import type { Request } from 'express';
import { ENV, Env } from '../config/env';
import { parseCookies } from './cookies';
import { IS_PUBLIC, PERMISSIONS_KEY } from './decorators';
import { SESSION_COOKIE, SessionService } from './session.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard: every route requires a valid session unless marked @Public(), and every
 * @RequirePermission is checked here on the server. The UI is never trusted.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly origin: string;

  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    @Inject(ENV) env: Env,
  ) {
    this.origin = new URL(env.APP_BASE_URL).origin;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const req = ctx.switchToHttp().getRequest<Request>();

    // CSRF defence on top of SameSite=Lax: state-changing requests must come from our own origin.
    // Checked before the @Public() shortcut so public POSTs (sign-in) are covered too.
    if (!SAFE_METHODS.has(req.method) && req.headers.origin !== this.origin) {
      throw new ForbiddenException('Cross-origin request rejected');
    }
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const user = await this.sessions.resolve(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    if (!user) throw new UnauthorizedException();
    req.user = user;

    const required = this.reflector.getAllAndOverride<PermissionKey[] | undefined>(PERMISSIONS_KEY, targets);
    if (required?.some((p) => !user.permissions.includes(p))) throw new ForbiddenException('Insufficient permissions');
    return true;
  }
}
