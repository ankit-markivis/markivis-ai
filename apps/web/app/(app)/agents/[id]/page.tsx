import type { Metadata } from 'next';
import { AgentWorkspace } from '@/components/agents/agent-workspace';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Agent' };

// Visibility and rights come from the API (404 when not shared with you).
export default async function AgentPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  return <AgentWorkspace id={id} />;
}
