import type { Metadata } from 'next';
import { PageHeader } from '@/components/page';
import { UsersAdmin } from '@/components/users-admin';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Console' };

export default async function AdminPage() {
  const me = await requireUser('users.read');
  return (
    <>
      <PageHeader title="Console" description="People, roles and departments. Models, limits, usage and the audit log have their own pages." />
      <UsersAdmin meId={me.id} canManage={me.permissions.includes('users.manage')} />
    </>
  );
}
