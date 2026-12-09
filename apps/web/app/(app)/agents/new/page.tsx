import type { Metadata } from 'next';
import { AgentWorkspace } from '@/components/agents/agent-workspace';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'New agent' };

export default async function NewAgentPage() {
  await requireUser('agents.create');
  return <AgentWorkspace id={null} />;
}
