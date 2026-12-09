import type { Metadata } from 'next';
import { ModelsAdmin } from '@/components/admin-ai/models-admin';
import { PageHeader } from '@/components/page';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Models' };

export default async function Page() {
  await requireUser('models.manage');
  return (
    <>
      <PageHeader title="Models" description="AI models from every connected provider, their prices and who may use them. Model ids live only here, never in code." />
      <ModelsAdmin />
    </>
  );
}
