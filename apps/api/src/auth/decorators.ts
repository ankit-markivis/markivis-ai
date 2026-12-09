import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '@companyai/shared';
import type { Request } from 'express';
import { AuthUser } from './auth.types';

export const IS_PUBLIC = 'isPublic';
export const PERMISSIONS_KEY = 'permissions';

/** Opt a route out of the global authentication guard. Everything else requires a session. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Require ALL of these permissions. Routes without it only require authentication. */
export const RequirePermission = (...permissions: PermissionKey[]) => SetMetadata(PERMISSIONS_KEY, permissions);

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest<Request>().user!,
);
