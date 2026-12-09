import type { Metadata } from 'next';
import { AuditLog } from '@/components/admin/audit-log';
import { PageHeader } from '@/components/page';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Audit log' };

export default async function Page() {
  await requireUser('audit.read');
  return (
    <>
      <PageHeader title="Audit log" description="Every administrative change and sensitive action, newest first." />
      <AuditLog />
    </>
  );
}
