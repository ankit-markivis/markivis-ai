import { Palette } from 'lucide-react';
import type { Metadata } from 'next';
import { ComingSoon, PageHeader } from '@/components/page';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Creative Studio' };

export default async function Page() {
  await requireUser('creative.use');
  return (
    <>
      <PageHeader title="Creative Studio" description="Brand-aware image generation and design feedback." />
      <ComingSoon
        icon={Palette} title="Creative Studio" phase={7}
        points={[
          'Text-to-image, editing and variations',
          'Project brand guidelines included in every request',
          'Guideline review step before an asset is used',
        ]}
      />
    </>
  );
}
