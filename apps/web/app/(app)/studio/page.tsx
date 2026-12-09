import type { Metadata } from 'next';
import { PageHeader } from '@/components/page';
import { CreativeStudio } from '@/components/studio/creative-studio';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Creative Studio' };

export default async function Page() {
  await requireUser('creative.use');
  return (
    <>
      <PageHeader title="Creative Studio" description="Generate, edit and review images with your project's brand guidelines. Every image stays in its project's library." />
      <CreativeStudio />
    </>
  );
}
