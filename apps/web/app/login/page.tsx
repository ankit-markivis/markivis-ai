import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/login-form';
import { homeFor } from '@/lib/nav';
import { getMe } from '@/lib/server-api';

export const metadata: Metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const me = await getMe();
  if (me) redirect(homeFor(me.permissions));
  return (
    <main className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-2.5">
          <span className="grid size-8 place-items-center rounded-lg bg-accent text-xs font-bold text-accent-fg">AI</span>
          <span className="text-lg font-semibold tracking-tight">Markivis AI</span>
        </div>
        <div className="rounded-xl border border-line bg-surface p-6 shadow-sm">
          <h1 className="text-base font-semibold">Sign in</h1>
          <p className="mt-1 mb-5 text-[13px] text-muted">Use the account your administrator created for you.</p>
          <LoginForm />
        </div>
      </div>
    </main>
  );
}
