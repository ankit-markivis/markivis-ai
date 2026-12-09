import type { Me, PermissionKey } from '@companyai/shared';
import { redirect } from 'next/navigation';
import { homeFor } from './nav';
import { getMe } from './server-api';

/** Page guard for UX only: the API checks the same permission on every call. */
export async function requireUser(permission?: PermissionKey): Promise<Me> {
  const me = await getMe();
  if (!me) redirect('/login');
  if (permission && !me.permissions.includes(permission)) redirect(homeFor(me.permissions));
  return me;
}
