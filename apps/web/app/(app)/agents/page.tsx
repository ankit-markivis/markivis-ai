import type { Metadata } from 'next';
import { AgentsList } from '@/components/agents/agents-list';
import { PageHeader } from '@/components/page';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Agents' };

export default async function AgentsPage() {
  const me = await requireUser();
  return (
    <>
      <PageHeader title="Agents" description="Reusable assistants with your instructions and tools. Share them with people, projects or departments." />
      <AgentsList meId={me.id} canCreate={me.permissions.includes('agents.create')} />
    </>
  );
}
