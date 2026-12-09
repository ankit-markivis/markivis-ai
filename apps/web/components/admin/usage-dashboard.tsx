'use client';

import type { SystemHealth, UsageGroup, UsageReport, UsageRow } from '@companyai/shared';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Alert, Select } from '../ui/field';

const RANGES = [7, 30, 90, 365] as const;
const METRICS = {
  requests: { label: 'Requests', value: (r: UsageRow) => r.requests },
  tokens: { label: 'Tokens', value: (r: UsageRow) => r.promptTokens + r.completionTokens },
  images: { label: 'Images', value: (r: UsageRow) => r.images },
  cost: { label: 'Estimated cost', value: (r: UsageRow) => Number(r.estimatedCost ?? 0) },
} as const;
type Metric = keyof typeof METRICS;
const BREAKDOWNS: { id: UsageGroup; label: string }[] = [
  { id: 'user', label: 'Person' },
  { id: 'department', label: 'Department' },
  { id: 'project', label: 'Project' },
  { id: 'agent', label: 'Agent' },
  { id: 'model', label: 'Model' },
  { id: 'provider', label: 'Provider' },
  { id: 'kind', label: 'Kind of call' },
];

const iso = (d: Date) => d.toISOString().slice(0, 10);
const fmt = new Intl.NumberFormat();
const money = (r: UsageRow) => (r.estimatedCost === null ? '—' : r.currency === 'MIXED' ? `${r.estimatedCost} (mixed currencies)` : `${Number(r.estimatedCost).toFixed(2)} ${r.currency ?? ''}`);

/** Every day (or Monday of every week) in the range, so quiet days show as zero instead of disappearing. */
function timeline(report: UsageReport): UsageRow[] {
  const byKey = new Map(report.rows.map((r) => [r.key, r]));
  const step = report.groupBy === 'week' ? 7 : 1;
  const d = new Date(`${report.from}T00:00:00Z`);
  if (step === 7) d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const out: UsageRow[] = [];
  for (; iso(d) <= report.to; d.setUTCDate(d.getUTCDate() + step)) {
    const key = iso(d);
    out.push(byKey.get(key) ?? { ...report.total, key, label: step === 7 ? `Week of ${key}` : key, requests: 0, failures: 0, promptTokens: 0, completionTokens: 0, images: 0, avgLatencyMs: 0, estimatedCost: null });
  }
  return out;
}

export function UsageDashboard() {
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const [metric, setMetric] = useState<Metric>('requests');
  const [breakdown, setBreakdown] = useState<UsageGroup>('user');
  const [series, setSeries] = useState<UsageReport | null>(null);
  const [table, setTable] = useState<UsageReport | null>(null);
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const to = iso(new Date());
  const from = iso(new Date(Date.now() - (days - 1) * 86_400_000));

  useEffect(() => {
    api.systemHealth().then(setHealth, (e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    api.usage(from, to, days > 92 ? 'week' : 'day').then(setSeries, (e: Error) => setError(e.message));
  }, [from, to, days]);
  useEffect(() => {
    api.usage(from, to, breakdown).then(setTable, (e: Error) => setError(e.message));
  }, [from, to, breakdown]);

  const total = series?.total;
  const mixed = total?.currency === 'MIXED';

  return (
    <div className="space-y-6 px-6 py-6 md:px-8">
      {error && <Alert>{error}</Alert>}
      {health && <HealthPanel h={health} />}

      <div className="flex flex-wrap items-center gap-3" role="group" aria-label="Filters">
        <div className="flex rounded-lg border border-line p-0.5" role="radiogroup" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r} type="button" role="radio" aria-checked={days === r} onClick={() => setDays(r)} className={cn('rounded-md px-2.5 py-1 text-xs font-medium', days === r ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg')}>
              {r === 365 ? '1 year' : `${r} days`}
            </button>
          ))}
        </div>
        <Select aria-label="Measure" value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
          {Object.entries(METRICS).map(([k, m]) => (
            <option key={k} value={k} disabled={k === 'cost' && mixed}>
              {m.label}
            </option>
          ))}
        </Select>
        <span className="text-xs text-muted">
          {from} to {to} (UTC)
        </span>
      </div>

      {total && (
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Requests" value={fmt.format(total.requests)} note={total.requests ? `${((total.failures / total.requests) * 100).toFixed(1)}% failed` : undefined} />
          <Stat label="Tokens" value={fmt.format(total.promptTokens + total.completionTokens)} note={`${fmt.format(total.promptTokens)} in · ${fmt.format(total.completionTokens)} out`} />
          <Stat label="Images" value={fmt.format(total.images)} />
          <Stat label="Estimated cost" value={money(total)} note="From your price list; not a bill." />
        </dl>
      )}

      {series && <BarChart rows={timeline(series)} metric={metric} />}

      <section aria-label="Breakdown" className="space-y-3">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold">Breakdown by</h2>
          <Select aria-label="Breakdown by" value={breakdown} onChange={(e) => setBreakdown(e.target.value as UsageGroup)}>
            {BREAKDOWNS.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </Select>
        </div>
        {table && <UsageTable rows={table.rows} />}
      </section>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
      {note && <dd className="mt-0.5 text-xs text-muted">{note}</dd>}
    </div>
  );
}

/** Single series over time: one hue, no legend (the heading names it), hover/focus tooltip, table view. */
function BarChart({ rows, metric }: { rows: UsageRow[]; metric: Metric }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const m = METRICS[metric];
  const values = rows.map(m.value);
  const max = niceMax(Math.max(...values, 0));
  const ticks = [0, max / 2, max];
  const show = (v: number) => (metric === 'cost' ? v.toFixed(2) : fmt.format(v));
  const label = (r: UsageRow) => r.label.replace('Week of ', 'wk ');

  return (
    <figure className="rounded-xl border border-line bg-surface p-4">
      <figcaption className="mb-3 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">
          {m.label} per {rows[0]?.label.startsWith('Week') ? 'week' : 'day'}
        </span>
        <button type="button" onClick={() => setAsTable((t) => !t)} className="text-xs text-muted underline hover:text-fg">
          {asTable ? 'Show chart' : 'Show as table'}
        </button>
      </figcaption>
      {asTable ? (
        <div className="max-h-80 overflow-y-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="text-muted">
              <tr>
                <th className="py-1 font-medium">Period</th>
                <th className="text-right font-medium">{m.label}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.key} className="border-t border-line">
                  <td className="py-1">{r.label}</td>
                  <td className="text-right">{show(values[i])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex gap-2">
          <div className="relative flex h-48 w-12 flex-col-reverse justify-between text-right text-[11px] text-muted tabular-nums" aria-hidden>
            {ticks.map((t) => (
              <span key={t} className="leading-none">
                {show(t)}
              </span>
            ))}
          </div>
          <div className="relative flex-1">
            {ticks.map((t) => (
              <div key={t} className="absolute inset-x-0 border-t border-line" style={{ bottom: `${(t / max) * 100}%` }} aria-hidden />
            ))}
            <ol className="relative flex h-48 items-end gap-[2px]" aria-label={`${m.label} per period`}>
              {rows.map((r, i) => (
                <li
                  key={r.key}
                  tabIndex={0}
                  aria-label={`${r.label}: ${show(values[i])}`}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                  className="group relative flex h-full min-w-0 flex-1 items-end outline-none"
                >
                  <span
                    className={cn('w-full max-w-6 mx-auto rounded-t-[4px] bg-series-1 transition-opacity', hover !== null && hover !== i && 'opacity-50')}
                    style={{ height: values[i] ? `max(2px, ${(values[i] / max) * 100}%)` : 0 }}
                  />
                  {hover === i && (
                    <span role="tooltip" className={cn('pointer-events-none absolute bottom-full z-10 mb-1 whitespace-nowrap rounded-md border border-line bg-bg px-2 py-1 text-[11px] shadow', i > rows.length / 2 ? 'right-0' : 'left-0')}>
                      <span className="block text-muted">{r.label}</span>
                      <span className="font-semibold tabular-nums">{show(values[i])}</span>
                      {metric === 'requests' && r.failures > 0 && <span className="block text-muted">{r.failures} failed</span>}
                    </span>
                  )}
                </li>
              ))}
            </ol>
            <div className="mt-1 flex justify-between text-[11px] text-muted" aria-hidden>
              <span>{label(rows[0])}</span>
              <span>{label(rows[rows.length - 1])}</span>
            </div>
          </div>
        </div>
      )}
    </figure>
  );
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((n) => n >= v)!;
}

function UsageTable({ rows }: { rows: UsageRow[] }) {
  if (!rows.length) return <p className="text-[13px] text-muted">No AI calls in this period.</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full text-left text-[13px] tabular-nums">
        <thead className="text-xs text-muted">
          <tr className="border-b border-line">
            <th className="px-3 py-2 font-medium">Name</th>
            <th className="px-3 text-right font-medium">Requests</th>
            <th className="px-3 text-right font-medium">Failed</th>
            <th className="px-3 text-right font-medium">Tokens in</th>
            <th className="px-3 text-right font-medium">Tokens out</th>
            <th className="px-3 text-right font-medium">Images</th>
            <th className="px-3 text-right font-medium">Avg latency</th>
            <th className="px-3 text-right font-medium">Est. cost</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-line">
              <td className="px-3 py-2">{r.label}</td>
              <td className="px-3 text-right">{fmt.format(r.requests)}</td>
              <td className="px-3 text-right">{fmt.format(r.failures)}</td>
              <td className="px-3 text-right">{fmt.format(r.promptTokens)}</td>
              <td className="px-3 text-right">{fmt.format(r.completionTokens)}</td>
              <td className="px-3 text-right">{fmt.format(r.images)}</td>
              <td className="px-3 text-right">{fmt.format(Math.round(r.avgLatencyMs))} ms</td>
              <td className="px-3 text-right">{money(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HealthPanel({ h }: { h: SystemHealth }) {
  const items: { label: string; ok: boolean; detail: string }[] = [
    { label: 'Database', ok: h.database.ok, detail: h.database.ok ? `${h.database.latencyMs} ms` : 'Not reachable' },
    { label: 'File storage', ok: h.storage.ok, detail: `${h.storage.backend === 's3' ? 'S3 bucket' : 'Local disk'}: ${h.storage.ok ? 'reachable and writable' : 'not reachable'}` },
    {
      label: 'AI calls (24 h)',
      ok: h.last24h.failureRate < 0.1,
      detail: `${fmt.format(h.last24h.requests)} calls, ${(h.last24h.failureRate * 100).toFixed(1)}% failed`,
    },
    {
      label: 'Documents',
      ok: h.documents.failed === 0 && h.documents.chunksWithoutEmbedding === 0,
      detail: `${h.documents.processing} processing · ${h.documents.failed} failed · ${h.documents.chunksWithoutEmbedding} passages not indexed`,
    },
  ];
  return (
    <section aria-label="System health" className="space-y-2">
      <h2 className="text-sm font-semibold">System health</h2>
      <ul className="grid gap-2 md:grid-cols-2">
        {items.map((i) => (
          <li key={i.label} className="flex items-start gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[13px]">
            {i.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />}
            <span>
              <span className="font-medium">{i.label}</span>: {i.ok ? 'OK' : 'Needs attention'}
              <span className="block text-xs text-muted">{i.detail}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted">
        Providers with credentials: {h.providers.filter((p) => p.configured).map((p) => p.label).join(', ') || 'none'}. Having credentials does not prove they work; use Test on a model.
      </p>
    </section>
  );
}
