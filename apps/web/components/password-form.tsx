'use client';

import { useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Button } from './ui/button';
import { Alert, Field } from './ui/field';

export function PasswordForm() {
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    if (f.get('newPassword') !== f.get('confirm')) return setMsg({ tone: 'error', text: 'The new passwords do not match.' });
    setBusy(true);
    try {
      await api.changePassword(String(f.get('currentPassword')), String(f.get('newPassword')));
      form.reset();
      setMsg({ tone: 'success', text: 'Password changed. Your other sessions were signed out.' });
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" required />
      <Field label="New password" name="newPassword" type="password" autoComplete="new-password" minLength={12} required hint="At least 12 characters." />
      <Field label="Confirm new password" name="confirm" type="password" autoComplete="new-password" minLength={12} required />
      <Button type="submit" disabled={busy} className="justify-self-start">
        {busy ? 'Saving…' : 'Change password'}
      </Button>
    </form>
  );
}
