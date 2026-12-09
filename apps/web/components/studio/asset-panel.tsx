'use client';

import { PROVIDER_LABEL, type AssetDetail, type CreativeJobView, type CreativeModelOption, type ModelProvider } from '@companyai/shared';
import { Archive, ArchiveRestore, Download, Loader2, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert, inputClass, Select } from '../ui/field';

const SCORE_LABEL = { brandAlignment: 'Brand alignment', clarity: 'Clarity', composition: 'Composition', textLegibility: 'Text legibility' } as const;

export function AssetPanel({
  id,
  models,
  onClose,
  onOpen,
  onTag,
  onChanged,
  onJob,
}: {
  id: string;
  models: CreativeModelOption[];
  onClose: () => void;
  onOpen: (id: string) => void;
  onTag: (tag: string) => void;
  onChanged: () => void;
  onJob: (job: CreativeJobView) => void;
}) {
  const [a, setA] = useState<AssetDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const imageModels = models.filter((m) => m.capabilities.includes('IMAGE'));
  const visionModels = models.filter((m) => m.capabilities.includes('VISION'));

  useEffect(() => {
    setA(null);
    api.asset(id).then(setA, (e: Error) => setError(e.message));
  }, [id]);

  useEffect(() => {
    dialog.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  async function run(label: string, action: () => Promise<void>) {
    setError(null);
    setNotice(null);
    setWorking(label);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(null);
    }
  }

  function startEdit(e: FormEvent<HTMLFormElement>, kind: 'EDIT' | 'VARIATION') {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(kind, async () => {
      const job = await api.editImage(id, {
        kind,
        prompt: String(f.get('prompt') || '') || null,
        strength: Number(f.get('strength')),
        modelId: String(f.get('modelId') || '') || null,
        brand: { guidelines: f.get('brandGuidelines') === 'on', campaign: null },
      });
      onJob(job);
      setNotice(kind === 'EDIT' ? 'Edit started. The new version appears in Recent requests; the original stays as it is.' : 'Variation started. It appears in Recent requests.');
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={a?.title ?? 'Image'} className="relative flex h-full w-full max-w-2xl flex-col overflow-y-auto bg-bg shadow-xl outline-none">
        <div className="flex items-center gap-2 border-b border-line px-5 py-3">
          <h2 className="min-w-0 flex-1 truncate font-semibold">{a?.title ?? 'Loading…'}</h2>
          <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
            <X aria-hidden />
          </Button>
        </div>
        {!a ? (
          <div className="p-5">{error ? <Alert>{error}</Alert> : <Loader2 className="animate-spin text-muted" aria-hidden />}</div>
        ) : (
          <div className="space-y-5 p-5">
            <img src={api.assetUrl(a.id)} alt={a.title} className="max-h-[60vh] w-full rounded-lg border border-line bg-surface-2 object-contain" />
            {error && <Alert>{error}</Alert>}
            {notice && <Alert tone="success">{notice}</Alert>}
            <div className="flex flex-wrap gap-2">
              <a href={api.assetUrl(a.id, true)} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line px-2.5 text-[13px] font-medium hover:bg-surface-2">
                <Download className="size-4" aria-hidden /> Download
              </a>
              {a.canManage && (
                <>
                  <Button variant="outline" size="sm" onClick={() => run('archive', async () => (setA({ ...a, ...(await api.updateAsset(a.id, { archived: !a.archived })) }), onChanged()))}>
                    {a.archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />} {a.archived ? 'Restore' : 'Archive'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      window.confirm(`Delete "${a.title}"? The file is removed; other versions stay.`) &&
                      run('delete', async () => {
                        await api.deleteAsset(a.id);
                        onChanged();
                        onClose();
                      })
                    }
                  >
                    <Trash2 aria-hidden /> Delete
                  </Button>
                </>
              )}
            </div>

            <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
              <dt className="text-muted">Project</dt>
              <dd>{a.projectName}</dd>
              <dt className="text-muted">Made by</dt>
              <dd>
                {a.createdBy.name} · {new Date(a.createdAt).toLocaleString()}
              </dd>
              <dt className="text-muted">Model</dt>
              <dd>{a.model ? `${a.model.label ?? a.model.modelId} (${PROVIDER_LABEL[a.model.provider as ModelProvider] ?? a.model.provider}, ${a.model.modelId})` : 'Uploaded image'}</dd>
              {a.prompt && (
                <>
                  <dt className="text-muted">Prompt</dt>
                  <dd className="whitespace-pre-wrap">{a.prompt}</dd>
                </>
              )}
              {a.params.brandApplied === true && (
                <>
                  <dt className="text-muted">Brand context</dt>
                  <dd>{[(a.params.guidelineVersions as string[] | undefined)?.join(', '), a.params.campaign ? `campaign: ${String(a.params.campaign)}` : null].filter(Boolean).join(' · ') || 'Applied'}</dd>
                </>
              )}
              <dt className="text-muted">Size</dt>
              <dd>
                {a.width}×{a.height} · {(a.sizeBytes / 1024).toFixed(0)} KB
              </dd>
            </dl>

            <TagEditor asset={a} onSaved={(tags) => (setA({ ...a, tags }), onChanged())} onTag={onTag} />

            {a.versions.length > 1 && (
              <div>
                <h3 className="mb-2 text-[13px] font-semibold">Versions</h3>
                <ol className="flex flex-wrap gap-2">
                  {a.versions.map((v) => (
                    <li key={v.id}>
                      <button type="button" onClick={() => onOpen(v.id)} aria-current={v.id === a.id} className={cn('rounded-md border px-2 py-1 text-xs', v.id === a.id ? 'border-accent bg-accent/10' : 'border-line hover:bg-surface-2')}>
                        v{v.version} · {v.kind.toLowerCase()}
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {imageModels.length > 0 && (
              <form onSubmit={(e) => startEdit(e, (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'VARIATION' ? 'VARIATION' : 'EDIT')} className="grid gap-3 rounded-xl border border-line bg-surface p-4" aria-label="Edit or vary">
                <h3 className="text-[13px] font-semibold">Edit or make a variation</h3>
                <textarea name="prompt" maxLength={2000} rows={2} className={cn(inputClass, 'h-auto py-2')} placeholder="Describe the change (variations can leave this empty)" aria-label="Change" />
                <div className="flex flex-wrap items-center gap-3 text-[13px]">
                  <label className="flex items-center gap-2">
                    Strength
                    <input type="range" name="strength" min={0.1} max={1} step={0.05} defaultValue={0.6} aria-label="Strength" />
                  </label>
                  <Select name="modelId" aria-label="Model">
                    {imageModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </Select>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" name="brandGuidelines" defaultChecked className="accent-[var(--color-accent)]" /> Brand guidelines
                  </label>
                </div>
                <div className="flex gap-2">
                  <Button type="submit" size="sm" value="EDIT" disabled={!!working}>
                    Edit
                  </Button>
                  <Button type="submit" size="sm" variant="outline" value="VARIATION" disabled={!!working}>
                    Variation
                  </Button>
                </div>
              </form>
            )}

            <section aria-label="AI review" className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="flex-1 text-[13px] font-semibold">AI creative review</h3>
                {visionModels.length > 0 ? (
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const modelId = String(new FormData(e.currentTarget).get('modelId') || '') || null;
                      void run('review', async () => setA(await api.reviewAsset(a.id, modelId)));
                    }}
                  >
                    <Select name="modelId" aria-label="Review model">
                      {visionModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </Select>
                    <Button type="submit" size="sm" variant="outline" disabled={!!working}>
                      {working === 'review' && <Loader2 className="animate-spin" aria-hidden />} {a.review ? 'Review again' : 'Review'}
                    </Button>
                  </form>
                ) : (
                  <span className="text-xs text-muted">Needs a model with vision.</span>
                )}
              </div>
              {a.review && (
                <div className="space-y-3 rounded-xl border border-line bg-surface p-4 text-[13px]">
                  <p>{a.review.summary}</p>
                  <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {(Object.keys(SCORE_LABEL) as (keyof typeof SCORE_LABEL)[]).map((k) => (
                      <div key={k} className="rounded-lg bg-surface-2 p-2">
                        <dt className="text-xs text-muted">{SCORE_LABEL[k]}</dt>
                        <dd className="text-base font-semibold">{a.review!.scores[k]} / 5</dd>
                      </div>
                    ))}
                  </dl>
                  <ReviewList title="Strengths" items={a.review.strengths} />
                  <ReviewList title="Issues" items={a.review.issues.map((i) => `${i.severity.toUpperCase()}: ${i.note}`)} />
                  <ReviewList title="Suggestions" items={a.review.suggestions} />
                  <p className="text-xs text-muted">
                    {a.review.disclaimer} Reviewed by {a.review.model}.
                  </p>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

function ReviewList({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <h4 className="text-xs font-semibold text-muted">{title}</h4>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {items.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ul>
    </div>
  );
}

function TagEditor({ asset, onSaved, onTag }: { asset: AssetDetail; onSaved: (tags: string[]) => void; onTag: (tag: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {asset.tags.map((t) => (
          <button key={t} type="button" onClick={() => onTag(t)} className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-muted hover:text-fg">
            #{t}
          </button>
        ))}
      </div>
      {asset.canManage && (
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const raw = String(new FormData(e.currentTarget).get('tags') ?? '');
            const tags = raw.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
            try {
              const saved = await api.updateAsset(asset.id, { tags });
              setError(null);
              onSaved(saved.tags);
            } catch (err) {
              setError((err as Error).message);
            }
          }}
        >
          <input name="tags" defaultValue={asset.tags.join(', ')} aria-label="Tags (comma separated)" placeholder="Tags, comma separated" className={inputClass} />
          <Button type="submit" size="sm" variant="outline">
            Save tags
          </Button>
        </form>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
