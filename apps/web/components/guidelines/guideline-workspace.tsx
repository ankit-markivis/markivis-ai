'use client';

import type { ConflictItem, ConflictReport, GuidelineDetail, GuidelineDiff, GuidelineRuleView, GuidelineVersionDetail, RuleInput } from '@companyai/shared';
import { ArrowDown, ArrowUp, GitCompare, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert, inputClass, Select } from '../ui/field';
import { Tag } from '../projects/labels';
import { Panel } from '../projects/project-workspace';
import { RuleList, SCOPE_LABEL, Strength, VERSION_STATUS_LABEL } from './labels';

type EditableRule = { section: string; topic: string; value: string; strength: RuleInput['strength']; statement: string };
const editable = (r: GuidelineRuleView): EditableRule => ({ section: r.section, topic: r.topic ?? '', value: r.value ?? '', strength: r.strength, statement: r.statement });
const blank = (section = 'General'): EditableRule => ({ section, topic: '', value: '', strength: 'PREFERENCE', statement: '' });

const SEVERITY: Record<ConflictItem['severity'], { label: string; className: string }> = {
  blocking: { label: 'Blocks publishing', className: 'border-danger/40 bg-danger/5' },
  warning: { label: 'Warning', className: 'border-amber-500/40 bg-amber-500/5' },
  override: { label: 'Override', className: 'border-line' },
};

function Conflicts({ report }: { report: ConflictReport }) {
  if (!report.items.length) return <Alert tone="success">No conflicts with other guidelines.</Alert>;
  return (
    <section aria-label="Conflict report" className="space-y-2">
      <p className="text-[13px] font-medium">
        {report.blocking ? `${report.blocking} conflict(s) block publishing.` : 'Nothing blocks publishing.'} {report.items.length - report.blocking} note(s).
      </p>
      <ul className="space-y-2">
        {report.items.map((c, i) => (
          <li key={i} className={cn('rounded-lg border p-3 text-[13px]', SEVERITY[c.severity].className)}>
            <p className="text-xs font-semibold">
              {SEVERITY[c.severity].label} · <span className="font-mono">{c.topic}</span>
            </p>
            <p className="mt-1">{c.message}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function DiffView({ d }: { d: GuidelineDiff }) {
  const none = !d.added.length && !d.removed.length && !d.changed.length;
  const line = (r: GuidelineRuleView) => `${r.strength === 'STRICT' ? 'MUST' : 'SHOULD'}: ${r.statement}${r.topic ? ` [${r.topic} = ${r.value}]` : ''}`;
  return (
    <section aria-label="Changes" className="space-y-1.5 text-[13px]">
      <p className="text-xs font-semibold text-muted">
        v{d.from} → v{d.to}
      </p>
      {none && <p className="text-muted">No differences.</p>}
      {d.added.map((r, i) => (
        <p key={`a${i}`} className="rounded bg-emerald-500/10 px-2 py-1">+ {line(r)}</p>
      ))}
      {d.removed.map((r, i) => (
        <p key={`r${i}`} className="rounded bg-danger/10 px-2 py-1 line-through decoration-danger/50">− {line(r)}</p>
      ))}
      {d.changed.map((c, i) => (
        <div key={`c${i}`} className="rounded bg-amber-500/10 px-2 py-1">
          <p className="line-through decoration-muted">{line(c.before)}</p>
          <p>→ {line(c.after)}</p>
        </div>
      ))}
    </section>
  );
}

function DraftEditor({ g, initial, initialNote, onChanged }: { g: GuidelineDetail; initial: GuidelineRuleView[]; initialNote: string; onChanged: () => Promise<void> }) {
  const [rules, setRules] = useState<EditableRule[]>(() => (initial.length ? initial.map(editable) : [blank()]));
  const [note, setNote] = useState(initialNote);
  const [report, setReport] = useState<ConflictReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const set = (i: number, patch: Partial<EditableRule>) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, by: number) =>
    setRules((rs) => {
      const next = [...rs];
      [next[i], next[i + by]] = [next[i + by], next[i]];
      return next;
    });

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && (e.body as { report?: ConflictReport })?.report) setReport((e.body as { report: ConflictReport }).report);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const save = () =>
    api.saveGuidelineDraft(g.id, {
      note: note || null,
      rules: rules.filter((r) => r.statement.trim()).map((r) => ({ ...r, topic: r.topic || null, value: r.value || null })),
    });

  return (
    <Panel title={g.hasDraft ? 'Draft' : 'New draft'}>
      <div className="space-y-3">
        <ol className="space-y-3" aria-label="Draft rules">
          {rules.map((r, i) => (
            <li key={i} className="grid gap-2 rounded-lg border border-line p-3 md:grid-cols-[140px_1fr]">
              <div className="grid content-start gap-2">
                <input aria-label={`Rule ${i + 1} section`} className={inputClass} value={r.section} onChange={(e) => set(i, { section: e.target.value })} placeholder="Section" />
                <Select aria-label={`Rule ${i + 1} strength`} value={r.strength} onChange={(e) => set(i, { strength: e.target.value as EditableRule['strength'] })} className="w-full">
                  <option value="STRICT">MUST</option>
                  <option value="PREFERENCE">SHOULD</option>
                </Select>
              </div>
              <div className="grid gap-2">
                <textarea
                  aria-label={`Rule ${i + 1} statement`}
                  rows={2}
                  className={cn(inputClass, 'h-auto py-2')}
                  value={r.statement}
                  onChange={(e) => set(i, { statement: e.target.value })}
                  placeholder="The instruction, in plain words"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <input aria-label={`Rule ${i + 1} topic`} className={cn(inputClass, 'w-52 font-mono text-xs')} value={r.topic} onChange={(e) => set(i, { topic: e.target.value })} placeholder="topic (optional), e.g. brand.tone" />
                  <input aria-label={`Rule ${i + 1} value`} className={cn(inputClass, 'w-40 text-xs')} value={r.value} onChange={(e) => set(i, { value: e.target.value })} placeholder="value" disabled={!r.topic} />
                  <span className="flex-1" />
                  <Button variant="ghost" size="icon" aria-label={`Move rule ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp aria-hidden />
                  </Button>
                  <Button variant="ghost" size="icon" aria-label={`Move rule ${i + 1} down`} disabled={i === rules.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown aria-hidden />
                  </Button>
                  <Button variant="ghost" size="icon" aria-label={`Remove rule ${i + 1}`} onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}>
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ol>
        <Button variant="outline" size="sm" onClick={() => setRules((rs) => [...rs, blank(rs.at(-1)?.section)])}>
          <Plus aria-hidden /> Add rule
        </Button>
        <p className="text-xs text-muted">Give a rule a topic and value (e.g. brand.color.primary = #0055ff) to have it checked against other guidelines. Rules with empty text are dropped.</p>
        <div className="grid gap-1.5">
          <label htmlFor="g-note" className="text-[13px] font-medium">What changed</label>
          <input id="g-note" className={inputClass} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {error && <Alert>{error}</Alert>}
        {saved && <Alert tone="success">Draft saved.</Alert>}
        {report && <Conflicts report={report} />}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => run(async () => { await save(); setSaved(true); await onChanged(); })}>Save draft</Button>
          <Button variant="outline" disabled={busy} onClick={() => run(async () => { await save(); setReport(await api.checkGuidelineDraft(g.id)); await onChanged(); })}>
            <ShieldAlert aria-hidden /> Check conflicts
          </Button>
          {g.access.canPublish && (
            <Button variant="outline" disabled={busy} onClick={() => run(async () => { await save(); await api.publishGuideline(g.id); setReport(null); await onChanged(); })}>
              Publish
            </Button>
          )}
          {g.hasDraft && (
            <Button variant="ghost" disabled={busy} onClick={() => run(async () => { await api.discardGuidelineDraft(g.id); await onChanged(); })}>
              Discard draft
            </Button>
          )}
        </div>
        {!g.access.canPublish && <p className="text-xs text-muted">A Super Admin publishes drafts. Check conflicts first so the draft is ready.</p>}
      </div>
    </Panel>
  );
}

export function GuidelineWorkspace({ id }: { id: string }) {
  const [g, setG] = useState<GuidelineDetail | null>(null);
  const [shown, setShown] = useState<GuidelineVersionDetail | null>(null);
  const [draft, setDraft] = useState<GuidelineVersionDetail | null>(null);
  const [editing, setEditing] = useState(false);
  const [compare, setCompare] = useState<GuidelineDiff | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const detail = await api.guideline(id);
      setG(detail);
      setCompare(null);
      const draftV = detail.versions.find((v) => v.status === 'DRAFT');
      setDraft(draftV ? await api.guidelineVersion(id, draftV.version) : null);
      setEditing(!!draftV);
      setShown(detail.published ? await api.guidelineVersion(id, detail.published.version) : null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setNotFound(true);
      else setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (notFound) {
    return (
      <div className="mx-auto mt-16 max-w-sm px-6 text-center">
        <h1 className="text-base font-semibold">Guideline not found</h1>
        <p className="mt-1 text-[13px] text-muted">It does not exist, or it belongs to a project you cannot access.</p>
        <Link href="/guidelines" className="mt-4 inline-block text-[13px] text-accent underline">Back to guidelines</Link>
      </div>
    );
  }
  if (!g) return <p className="px-8 py-6 text-[13px] text-muted">{error ?? 'Loading…'}</p>;

  const history = g.versions.filter((v) => v.status !== 'DRAFT');
  return (
    <>
      <header className="border-b border-line px-6 py-5 md:px-8">
        <Link href="/guidelines" className="text-xs text-muted hover:text-fg">Guidelines</Link>
        <h1 className="mt-1 text-lg font-semibold tracking-tight">{g.title}</h1>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <Tag>{SCOPE_LABEL[g.scope]}</Tag>
          {g.project && <Tag>{g.project.name}</Tag>}
          {g.department && <Tag>{g.department.name}</Tag>}
          <span className="text-xs text-muted">{g.published ? `v${g.published.version} published ${new Date(g.published.publishedAt).toLocaleDateString()}` : 'Not published yet'}</span>
        </div>
      </header>

      <div className="space-y-4 px-6 py-6 md:px-8">
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
          <div className="space-y-4">
            {editing ? (
              <DraftEditor key={`${draft?.version ?? 'new'}:${g.updatedAt}`} g={g} initial={draft?.rules ?? shown?.rules ?? []} initialNote={draft?.note ?? ''} onChanged={load} />
            ) : (
              g.access.canEdit && (
                <Button variant="outline" onClick={() => setEditing(true)}>
                  {g.published ? 'Start a new version' : 'Write the first version'}
                </Button>
              )
            )}
            <Panel title={shown ? `Version ${shown.version} · ${VERSION_STATUS_LABEL[shown.status]}` : 'Published rules'}>
              {shown ? (
                <>
                  {shown.note && <p className="mb-3 text-xs text-muted">{shown.note}</p>}
                  <RuleList rules={shown.rules} label="Rules" />
                </>
              ) : (
                <p className="text-[13px] text-muted">Nothing is published yet, so the AI does not use these guidelines.</p>
              )}
            </Panel>
            {compare && (
              <Panel title="Compare">
                <DiffView d={compare} />
              </Panel>
            )}
          </div>

          <Panel title="History">
            <ul className="space-y-2" aria-label="Versions">
              {!history.length && <li className="text-xs text-muted">No published versions yet.</li>}
              {history.map((v) => (
                <li key={v.version} className="flex items-center gap-2">
                  <button
                    type="button"
                    className={cn('min-w-0 flex-1 rounded-md px-2 py-1 text-left hover:bg-surface-2', shown?.version === v.version && 'bg-surface-2')}
                    onClick={async () => setShown(await api.guidelineVersion(id, v.version))}
                  >
                    <span className="flex items-center gap-2 text-[13px] font-medium">
                      v{v.version} <span className="text-xs font-normal text-muted">{VERSION_STATUS_LABEL[v.status]}</span>
                    </span>
                    <span className="block truncate text-xs text-muted">
                      {v.publishedBy ?? v.createdBy} · {new Date(v.publishedAt ?? v.createdAt).toLocaleDateString()} · {v.ruleCount} rules
                    </span>
                  </button>
                  {v.version > 1 && (
                    <Button variant="ghost" size="icon" aria-label={`Compare v${v.version - 1} with v${v.version}`} onClick={async () => setCompare(await api.guidelineDiff(id, v.version - 1, v.version))}>
                      <GitCompare aria-hidden />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-4 flex items-start gap-1.5 text-xs text-muted">
              <Strength strength="STRICT" /> rules cannot be overridden by weaker layers; <Strength strength="PREFERENCE" /> rules can.
            </p>
          </Panel>
        </div>
      </div>
    </>
  );
}
