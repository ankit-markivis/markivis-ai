import type { Metadata } from 'next';
import { LimitsAdmin } from '@/components/admin/limits-admin';
import { PageHeader } from '@/components/page';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Limits' };

export default async function Page() {
  await requireUser('models.manage');
  return (
    <>
      <PageHeader title="Limits" description="Caps on AI use per organization, person, department or project." />
      <LimitsAdmin />
    </>
  );
}
