import type { Metadata } from 'next';
import { ChatWorkspace } from '@/components/chat/chat-workspace';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Chat' };

const uuid = /^[0-9a-f-]{36}$/i;

export default async function Page({ searchParams }: { searchParams: Promise<{ agent?: string; project?: string }> }) {
  const me = await requireUser('chat.use');
  const { agent, project } = await searchParams;
  return (
    <ChatWorkspace
      key={`${agent ?? ''}:${project ?? ''}`}
      agentId={agent && uuid.test(agent) ? agent : null}
      projectId={project && uuid.test(project) ? project : null}
      canManageModels={me.permissions.includes('models.manage')}
    />
  );
}
