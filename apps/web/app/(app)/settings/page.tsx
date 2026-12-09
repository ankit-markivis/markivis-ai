import type { Metadata } from 'next';
import { PageHeader } from '@/components/page';
import { PasswordForm } from '@/components/password-form';
import { requireUser } from '@/lib/session';

export const metadata: Metadata = { title: 'Settings' };

export default async function SettingsPage() {
  const me = await requireUser();
  return (
    <>
      <PageHeader title="Settings" description={me.email} />
      <div className="max-w-md px-6 py-6 md:px-8">
        <h2 className="mb-4 text-sm font-semibold">Change password</h2>
        <PasswordForm />
      </div>
    </>
  );
}
