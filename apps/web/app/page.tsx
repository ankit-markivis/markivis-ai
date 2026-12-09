import { redirect } from 'next/navigation';
import { homeFor } from '@/lib/nav';
import { getMe } from '@/lib/server-api';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const me = await getMe();
  redirect(me ? homeFor(me.permissions) : '/login');
}
