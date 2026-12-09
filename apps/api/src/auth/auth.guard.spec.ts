import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Env } from '../config/env';
import { AuthGuard } from './auth.guard';
import { AuthUser } from './auth.types';
import { IS_PUBLIC, PERMISSIONS_KEY } from './decorators';
import { SessionService } from './session.service';

const env = { APP_BASE_URL: 'http://localhost:3000' } as Env;
const member: AuthUser = { id: 'u1', organizationId: 'o1', email: 'm@x.io', name: 'M', roles: ['TEAM_MEMBER'], permissions: ['chat.use'] };

function setup(opts: { user?: AuthUser | null; meta?: Record<string, unknown>; method?: string; origin?: string; cookie?: string }) {
  const req: Record<string, unknown> = { method: opts.method ?? 'GET', headers: { origin: opts.origin, cookie: opts.cookie ?? 'sid=t' } };
  const reflector = { getAllAndOverride: (key: string) => opts.meta?.[key] } as unknown as Reflector;
  const sessions = { resolve: jest.fn().mockResolvedValue(opts.user ?? null) } as unknown as SessionService;
  const ctx = { getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
  return { guard: new AuthGuard(reflector, sessions, env), ctx, req, sessions };
}

describe('AuthGuard', () => {
  it('rejects requests without a valid session', async () => {
    const { guard, ctx } = setup({ user: null });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('lets @Public routes through without a session', async () => {
    const { guard, ctx, sessions } = setup({ user: null, meta: { [IS_PUBLIC]: true } });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(sessions.resolve).not.toHaveBeenCalled();
  });

  it('rejects state-changing requests from another origin, even on @Public routes', async () => {
    const { guard, ctx } = setup({ method: 'POST', origin: 'http://evil.test', meta: { [IS_PUBLIC]: true } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects POST with no Origin header', async () => {
    const { guard, ctx } = setup({ method: 'POST', user: member });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('accepts same-origin POST and attaches the user', async () => {
    const { guard, ctx, req } = setup({ method: 'POST', origin: 'http://localhost:3000', user: member });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.user).toBe(member);
  });

  it('requires every listed permission', async () => {
    const ok = setup({ user: member, meta: { [PERMISSIONS_KEY]: ['chat.use'] } });
    await expect(ok.guard.canActivate(ok.ctx)).resolves.toBe(true);
    const denied = setup({ user: member, meta: { [PERMISSIONS_KEY]: ['chat.use', 'users.manage'] } });
    await expect(denied.guard.canActivate(denied.ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
