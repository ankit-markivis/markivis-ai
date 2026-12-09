import type { Metadata } from 'next';
import { AdminAiWorkspace } from '@/components/admin-ai/admin-ai-workspace';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Admin AI' };

export default async function Page() {
  const me = await requireUser('admin_ai.use');
  return <AdminAiWorkspace canManageModels={me.permissions.includes('models.manage')} />;
}
