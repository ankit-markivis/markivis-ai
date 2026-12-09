'use client';

import type { AdminActionResult, AdminActionView, AdminAiStatus, AdminConversationDetail, AdminConversationSummary } from '@companyai/shared';
import { Bot, Check, Copy, Plus, Search, Send, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert, inputClass } from '../ui/field';

const STARTERS = [
  'Who are the project admins, and which projects do they run?',
  'Show me who changed user roles this week.',
  'Create an internal project called "Brand refresh" for the Design department.',
];

const STATUS: Record<AdminActionView['status'], { label: string; className: string }> = {
  PROPOSED: { label: 'Waiting for your confirmation', className: 'text-accent' },
  EXECUTING: { label: 'Running…', className: 'text-muted' },
  EXECUTED: { label: 'Done', className: 'text-emerald-600 dark:text-emerald-400' },
  FAILED: { label: 'Failed', className: 'text-danger' },
  REJECTED: { label: 'Rejected, nothing changed', className: 'text-muted' },
  EXPIRED: { label: 'Expired, nothing changed', className: 'text-muted' },
};

const toolLabel = (t: string) => t.replaceAll('_', ' ');

function ActionCard({ a, busy, onDecide }: { a: AdminActionView; busy: boolean; onDecide: (confirm: boolean) => void }) {
  const s = STATUS[a.status];
  return (
    <section aria-label={`Proposed action: ${a.preview.title}`} className={cn('rounded-xl border bg-surface p-4', a.status === 'PROPOSED' ? 'border-accent/50' : 'border-line')}>
      <p className="text-[11px] font-medium tracking-wide text-muted uppercase">Proposed change</p>
      <p className="mt-1 text-[13px] font-semibold">{a.preview.title}</p>
      {a.preview.lines.length > 0 && (
        <ul className="mt-2 space-y-1 text-[13px]">
          {a.preview.lines.map((l) => (
            <li key={l} className="flex gap-2">
              <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-muted" />
              {l}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className={cn('text-xs font-medium', s.className)} role="status">
          {s.label}
          {a.error && `: ${a.error}`}
        </p>
        {a.status === 'PROPOSED' && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecide(false)}>
              <X aria-hidden /> Reject
            </Button>
            <Button size="sm" disabled={busy} onClick={() => onDecide(true)}>
              <Check aria-hidden /> Confirm
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

function Secret({ secret, onClose }: { secret: NonNullable<AdminActionResult['secret']>; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div role="alert" className="rounded-xl border border-accent/40 bg-accent/10 p-4">
      <p className="text-[13px] font-semibold">{secret.label}</p>
      <p className="mt-0.5 text-xs text-muted">Shown once and not stored. Share it securely; the user should change it after signing in.</p>
      <div className="mt-2 flex items-center gap-2">
        <code className="rounded-md border border-line bg-surface px-2 py-1 font-mono text-[13px]">{secret.value}</code>
        <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(secret.value).then(() => setCopied(true))}>
          <Copy aria-hidden /> {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Dismiss</Button>
      </div>
    </div>
  );
}

export function AdminAiWorkspace({ canManageModels }: { canManageModels: boolean }) {
  const [status, setStatus] = useState<AdminAiStatus | null>(null);
  const [list, setList] = useState<AdminConversationSummary[]>([]);
  const [conv, setConv] = useState<AdminConversationDetail | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<AdminActionResult['secret'] | null>(null);
  const end = useRef<HTMLDivElement>(null);

  const refreshList = useCallback(() => api.adminConversations().then(setList, () => undefined), []);
  useEffect(() => {
    api.adminAiStatus().then(setStatus, (e: Error) => setError(e.message));
    void refreshList();
  }, [refreshList]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [conv, busy]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function send(e?: FormEvent) {
    e?.preventDefault();
    const content = draft.trim();
    if (!content || busy) return;
    void run(async () => {
      const next = await api.adminSend(conv?.id ?? null, content);
      setDraft('');
      setConv(next);
      await refreshList();
    });
  }

  const decide = (actionId: string, confirm: boolean) =>
    run(async () => {
      const res = await (confirm ? api.adminConfirm(actionId) : api.adminReject(actionId));
      setConv(res.conversation);
      if (res.secret) setSecret(res.secret);
    });

  const ready = status?.connected && status.model;
  return (
    <div className="flex h-[calc(100dvh-49px)] md:h-dvh">
      <aside aria-label="Conversations" className="hidden w-64 shrink-0 flex-col border-r border-line lg:flex">
        <div className="p-3">
          <Button variant="outline" className="w-full" onClick={() => { setConv(null); setSecret(null); }}>
            <Plus aria-hidden /> New conversation
          </Button>
        </div>
        <ul className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
          {list.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => run(async () => setConv(await api.adminConversation(c.id)))}
                aria-current={conv?.id === c.id}
                className={cn('w-full truncate rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-surface-2', conv?.id === c.id ? 'bg-surface-2 font-medium' : 'text-muted')}
              >
                {c.title}
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-line px-6 py-4 md:px-8">
          <h1 className="text-lg font-semibold tracking-tight">Admin AI</h1>
          <p className="mt-0.5 text-xs text-muted">
            {status?.model ? `${status.model.label} · ` : ''}Lookups run immediately. Every change is shown as a proposal and runs only when you confirm it.
          </p>
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-6 md:px-8">
          <div className="mx-auto max-w-3xl space-y-4">
            {status && !status.connected && (
              <Alert>The model provider is not connected. Add a Hugging Face token (HF_TOKEN) to the server&apos;s .env and restart the API.</Alert>
            )}
            {status && !status.model && (
              <Alert>
                No Admin AI model is set up.{' '}
                {canManageModels ? <Link href="/admin/models" className="underline">Add one under Models</Link> : 'Ask a Super Admin to add one under Models.'}
              </Alert>
            )}
            {!conv && (
              <div className="pt-6 text-center">
                <Bot className="mx-auto size-7 text-accent" aria-hidden />
                <p className="mt-3 text-[13px] text-muted">Ask about users, projects or the audit log, or describe a change.</p>
                <div className="mt-4 grid gap-2">
                  {STARTERS.map((s) => (
                    <button key={s} type="button" disabled={!ready} onClick={() => setDraft(s)} className="rounded-lg border border-line px-3 py-2 text-left text-[13px] hover:bg-surface-2 disabled:opacity-50">
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {conv?.items.map((i) =>
              i.type === 'message' ? (
                <div key={i.id} className={cn('flex', i.role === 'user' && 'justify-end')}>
                  <p className={cn('max-w-[85%] rounded-2xl px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap', i.role === 'user' ? 'bg-accent text-accent-fg' : 'border border-line bg-surface')}>
                    {i.content}
                  </p>
                </div>
              ) : i.type === 'lookup' ? (
                <p key={i.id} className="flex items-center gap-1.5 text-xs text-muted">
                  <Search className="size-3.5" aria-hidden /> Looked up: {toolLabel(i.tool)}
                </p>
              ) : (
                <ActionCard key={i.id} a={i.action} busy={busy} onDecide={(c) => decide(i.action.id, c)} />
              ),
            )}
            {secret && <Secret secret={secret} onClose={() => setSecret(null)} />}
            {busy && <p className="text-xs text-muted" role="status">Working…</p>}
            {error && <Alert>{error}</Alert>}
            <div ref={end} />
          </div>
        </div>

        <form onSubmit={send} aria-label="Message the Admin AI" className="border-t border-line px-6 py-4 md:px-8">
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <label htmlFor="admin-ai-input" className="sr-only">Message</label>
            <textarea
              id="admin-ai-input"
              rows={2}
              maxLength={4000}
              value={draft}
              disabled={!ready}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
                if (e.key === 'Enter' && !e.shiftKey) send(e);
              }}
              placeholder={ready ? 'Ask or describe a change… (Enter to send, Shift+Enter for a new line)' : 'Admin AI is not ready'}
              className={cn(inputClass, 'h-auto resize-none py-2')}
            />
            <Button type="submit" disabled={!ready || busy || !draft.trim()} aria-label="Send">
              <Send aria-hidden />
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
