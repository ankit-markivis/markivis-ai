import type { PermissionKey, RoleKey } from '@companyai/shared';

export interface AuthUser {
  id: string;
  organizationId: string;
  email: string;
  name: string;
  roles: RoleKey[];
  permissions: PermissionKey[];
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}
