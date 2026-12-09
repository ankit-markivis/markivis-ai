'use client';

import type { AuditLogView } from '@companyai/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Button } from '../ui/button';
import { Alert, Field } from '../ui/field';

type Filters = { action?: string; from?: string; to?: string };

export function AuditLog() {
  const [items, setItems] = useState<AuditLogView[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (f: Filters, cursor?: string) => {
    setLoading(true);
    setError(null);
    try {
      const page = await api.auditLog({ ...f, cursor });
      setItems((prev) => (cursor ? [...prev, ...page.items] : page.items));
      setNext(page.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => void load({}), [load]);

  function filter(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const v: Filters = { action: String(f.get('action') || '') || undefined, from: String(f.get('from') || '') || undefined, to: String(f.get('to') || '') || undefined };
    setFilters(v);
    void load(v);
  }

  return (
    <div className="space-y-4 px-6 py-6 md:px-8">
      <form onSubmit={filter} aria-label="Filter audit log" className="flex flex-wrap items-end gap-3">
        <Field name="action" label="Action starts with" placeholder="e.g. user. or creative.asset" className="w-56" />
        <Field name="from" label="From" type="date" />
        <Field name="to" label="To" type="date" />
        <Button type="submit" variant="outline">
          Filter
        </Button>
      </form>
      <p className="text-xs text-muted">The audit log cannot be edited or deleted. Entries hold ids and field names only, never prompts, document text or secrets.</p>
      {error && <Alert>{error}</Alert>}
      {!loading && items.length === 0 && !error && <p className="text-[13px] text-muted">No entries match.</p>}
      {items.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-left text-[13px]">
            <thead className="text-xs text-muted">
              <tr className="border-b border-line">
                <th className="px-3 py-2 font-medium">When</th>
                <th className="px-3 font-medium">Who</th>
                <th className="px-3 font-medium">Action</th>
                <th className="px-3 font-medium">Target</th>
                <th className="px-3 font-medium">Detail</th>
              </tr>
            </thead>
            <tbody>
              {items.map((a) => (
                <tr key={a.id} className="border-t border-line align-top">
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">{new Date(a.createdAt).toLocaleString()}</td>
                  <td className="px-3 py-2">
                    {a.actor ? a.actor.name : 'System'}
                    {a.ip && <span className="block text-xs text-muted">{a.ip}</span>}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">{a.action}</td>
                  <td className="px-3 py-2 text-xs">
                    {a.targetType}
                    {a.targetId && <span className="block font-mono text-muted">{a.targetId}</span>}
                  </td>
                  <td className="max-w-md px-3 py-2">
                    {a.detail != null && <pre className="whitespace-pre-wrap break-all font-mono text-[11px] text-muted">{JSON.stringify(a.detail)}</pre>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {next && (
        <Button variant="outline" disabled={loading} onClick={() => load(filters, next)}>
          Load more
        </Button>
      )}
    </div>
  );
}
