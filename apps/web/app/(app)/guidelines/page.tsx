import type { Metadata } from 'next';
import { GuidelinesList } from '@/components/guidelines/guidelines-list';
import { PageHeader } from '@/components/page';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Guidelines' };

export default async function GuidelinesPage() {
  const me = await requireUser();
  return (
    <>
      <PageHeader title="Guidelines" description="Company, department and project rules the AI follows. Stronger layers win; MUST rules can never be overridden." />
      <GuidelinesList canPublish={me.permissions.includes('guidelines.publish')} canPropose={me.permissions.includes('guidelines.propose')} />
    </>
  );
}
