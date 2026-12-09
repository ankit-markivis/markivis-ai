'use client';

import { LIMIT_METRICS, LIMIT_PERIODS, LIMIT_SCOPES, type LimitMetric, type LimitScope, type UsageLimitView } from '@companyai/shared';
import { Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Button } from '../ui/button';
import { Alert, Field, Select } from '../ui/field';

const SCOPE_LABEL: Record<LimitScope, string> = { ORGANIZATION: 'Whole organization', USER: 'Person', DEPARTMENT: 'Department', PROJECT: 'Project' };
const METRIC_LABEL: Record<LimitMetric, string> = { REQUESTS: 'AI requests', TOKENS: 'Tokens', IMAGES: 'Images', COST: 'Estimated cost' };
const PERIOD_LABEL = { DAY: 'per day', MONTH: 'per month' } as const;

type Option = { id: string; name: string };

export function LimitsAdmin() {
  const [limits, setLimits] = useState<UsageLimitView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScope] = useState<LimitScope>('ORGANIZATION');
  const [targets, setTargets] = useState<Record<Exclude<LimitScope, 'ORGANIZATION'>, Option[]>>({ USER: [], DEPARTMENT: [], PROJECT: [] });

  useEffect(() => {
    api.limits().then(setLimits, (e: Error) => setError(e.message));
    Promise.all([api.users(), api.departments(), api.projects()]).then(
      ([u, d, p]) => setTargets({ USER: u.map((x) => ({ id: x.id, name: `${x.name} (${x.email})` })), DEPARTMENT: d, PROJECT: p.map((x) => ({ id: x.id, name: x.name })) }),
      () => undefined,
    );
  }, []);

  async function run(action: () => Promise<UsageLimitView[] | void>) {
    setError(null);
    try {
      const next = await action();
      setLimits(next ?? (await api.limits()));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(() =>
      api.addLimit({
        scope,
        targetId: String(f.get('targetId') || '') || null,
        metric: f.get('metric') as LimitMetric,
        period: f.get('period') as 'DAY' | 'MONTH',
        amount: Number(f.get('amount')),
      }),
    );
  }

  return (
    <div className="space-y-5 px-6 py-6 md:px-8">
      <p className="max-w-2xl text-[13px] text-muted">
        The server checks limits before every AI call and refuses calls over a limit with a clear message. A person-specific limit replaces the default for that person.
        Periods reset at midnight UTC (day) or on the 1st of the month. Cost limits use estimated costs from the model price list.
      </p>
      {error && <Alert>{error}</Alert>}
      <form onSubmit={add} aria-label="Add limit" className="flex max-w-4xl flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-4">
        <label className="grid gap-1.5 text-[13px] font-medium">
          Applies to
          <Select value={scope} onChange={(e) => setScope(e.target.value as LimitScope)}>
            {LIMIT_SCOPES.map((s) => (
              <option key={s} value={s}>
                {SCOPE_LABEL[s]}
              </option>
            ))}
          </Select>
        </label>
        {scope !== 'ORGANIZATION' && (
          <label className="grid gap-1.5 text-[13px] font-medium">
            {SCOPE_LABEL[scope]}
            <Select name="targetId" key={scope} required={scope !== 'USER'}>
              {scope === 'USER' && <option value="">Every person (default)</option>}
              {targets[scope].map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label className="grid gap-1.5 text-[13px] font-medium">
          Measure
          <Select name="metric">
            {LIMIT_METRICS.map((m) => (
              <option key={m} value={m}>
                {METRIC_LABEL[m]}
              </option>
            ))}
          </Select>
        </label>
        <Field name="amount" label="At most" type="number" min={0} step="any" required className="w-32" />
        <label className="grid gap-1.5 text-[13px] font-medium">
          Period
          <Select name="period">
            {LIMIT_PERIODS.map((p) => (
              <option key={p} value={p}>
                {PERIOD_LABEL[p]}
              </option>
            ))}
          </Select>
        </label>
        <Button type="submit">Add limit</Button>
      </form>

      {limits?.length === 0 && <p className="text-[13px] text-muted">No limits. AI use is unlimited.</p>}
      {!!limits?.length && (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-left text-[13px] tabular-nums">
            <thead className="text-xs text-muted">
              <tr className="border-b border-line">
                <th className="px-3 py-2 font-medium">Applies to</th>
                <th className="px-3 font-medium">Limit</th>
                <th className="px-3 font-medium">Used this period</th>
                <th className="px-3 font-medium">Resets</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {limits.map((l) => (
                <tr key={l.id} className="border-t border-line">
                  <td className="px-3 py-2">
                    {SCOPE_LABEL[l.scope]}
                    {l.scope !== 'ORGANIZATION' && `: ${l.targetLabel}`}
                  </td>
                  <td className="px-3">
                    {l.amount} {METRIC_LABEL[l.metric].toLowerCase()} {PERIOD_LABEL[l.period]}
                  </td>
                  <td className="px-3">{l.used ?? 'Differs per person'}</td>
                  <td className="px-3">{new Date(l.resetsAt).toLocaleString()}</td>
                  <td className="px-3 text-right">
                    <Button variant="ghost" size="icon" aria-label={`Delete limit for ${l.targetLabel}`} onClick={() => run(() => api.deleteLimit(l.id))}>
                      <Trash2 aria-hidden />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
