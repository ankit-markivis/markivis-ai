import type { Metadata } from 'next';
import { ProjectWorkspace } from '@/components/projects/project-workspace';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Project' };

// Visibility is decided by the API (404 for non-members); the workspace renders that state.
export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  return <ProjectWorkspace id={id} />;
}
