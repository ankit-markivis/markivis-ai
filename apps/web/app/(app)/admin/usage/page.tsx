import type { Metadata } from 'next';
import { UsageDashboard } from '@/components/admin/usage-dashboard';
import { PageHeader } from '@/components/page';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Usage' };

export default async function Page() {
  await requireUser('analytics.read');
  return (
    <>
      <PageHeader title="Usage" description="AI calls, tokens, images and estimated costs across the organization, plus system health." />
      <UsageDashboard />
    </>
  );
}
