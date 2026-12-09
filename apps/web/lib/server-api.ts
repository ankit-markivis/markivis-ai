import type { Me } from '@companyai/shared';
import { cookies } from 'next/headers';

const API = process.env.API_INTERNAL_URL ?? 'http://localhost:3001';

/** Server-side only. Forwards the session cookie; the API stays the sole authority on who is signed in. */
export async function getMe(): Promise<Me | null> {
  const sid = (await cookies()).get('sid')?.value;
  if (!sid) return null;
  try {
    const res = await fetch(`${API}/auth/me`, {
      headers: { cookie: `sid=${encodeURIComponent(sid)}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    return res.ok ? ((await res.json()) as Me) : null;
  } catch {
    return null;
  }
}
