import type { Metadata } from 'next';
import { PageHeader } from '@/components/page';
import { ProjectsList } from '@/components/projects/projects-list';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Projects' };

export default async function ProjectsPage() {
  const me = await requireUser();
  return (
    <>
      <PageHeader title="Projects" description="Client and internal projects you can access." />
      <ProjectsList canCreate={me.permissions.includes('projects.manage')} />
    </>
  );
}
