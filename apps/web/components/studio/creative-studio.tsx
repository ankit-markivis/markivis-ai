'use client';

import { ASPECT_RATIOS, type AspectRatio, type AssetView, type CreativeJobView, type CreativeModelOption, type ProjectSummary } from '@companyai/shared';
import { Loader2, Search, Upload, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert, Field, inputClass, Select } from '../ui/field';
import { AssetPanel } from './asset-panel';

const KIND_LABEL = { GENERATED: 'Generated', EDITED: 'Edited', VARIATION: 'Variation', UPLOAD: 'Upload' } as const;
const STATUS_LABEL = { QUEUED: 'Waiting', RUNNING: 'Generating', SUCCEEDED: 'Done', FAILED: 'Failed', CANCELLED: 'Cancelled' } as const;
const busy = (j: CreativeJobView) => j.status === 'QUEUED' || j.status === 'RUNNING';

export function CreativeStudio() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [models, setModels] = useState<CreativeModelOption[]>([]);
  const [projectId, setProjectId] = useState('');
  const [jobs, setJobs] = useState<CreativeJobView[]>([]);
  const [assets, setAssets] = useState<AssetView[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [filters, setFilters] = useState({ q: '', kind: '', tag: '', archived: 'false' });
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aspect, setAspect] = useState<AspectRatio>('1:1');
  const [sending, setSending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const imageModels = models.filter((m) => m.capabilities.includes('IMAGE'));

  useEffect(() => {
    api.projects().then((p) => {
      setProjects(p);
      setProjectId((cur) => cur || p[0]?.id || '');
    }, (e: Error) => setError(e.message));
  }, []);
  // Only the models this project may use (the project manager's approved list), re-read when the project changes.
  useEffect(() => {
    if (projectId) api.creativeModels(projectId).then(setModels, (e: Error) => setError(e.message));
  }, [projectId]);

  const loadAssets = useCallback(
    async (more = false) => {
      try {
        const page = await api.assets({ ...filters, projectId: projectId || undefined, cursor: more ? (cursor ?? undefined) : undefined });
        setAssets((cur) => (more && cur ? [...cur, ...page.items] : page.items));
        setCursor(page.nextCursor);
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [filters, projectId, cursor],
  );

  useEffect(() => {
    if (!projectId) return;
    void loadAssets();
    api.creativeJobs(projectId).then(setJobs, () => undefined);
  }, [projectId, filters]);

  // Poll while anything is in progress; refresh the library when a job finishes.
  const running = jobs.some(busy);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(async () => {
      const next = await Promise.all(jobs.map((j) => (busy(j) ? api.creativeJob(j.id).catch(() => j) : j)));
      if (next.some((j, i) => busy(jobs[i]) && !busy(j))) void loadAssets();
      setJobs(next);
    }, 1500);
    return () => clearInterval(t);
  }, [running, jobs, loadAssets]);

  async function generate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError(null);
    setSending(true);
    try {
      const job = await api.generateImage({
        projectId,
        modelId: String(f.get('modelId') || '') || null,
        prompt: String(f.get('prompt')),
        negativePrompt: String(f.get('negativePrompt') || '') || null,
        aspectRatio: aspect,
        title: String(f.get('title') || '') || null,
        brand: { guidelines: f.get('brandGuidelines') === 'on', campaign: String(f.get('campaign') || '') || null },
        ...(f.get('seed') ? { seed: Number(f.get('seed')) } : {}),
      });
      setJobs((cur) => [job, ...cur]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function upload(files: FileList | null) {
    if (!files?.length || !projectId) return;
    setError(null);
    try {
      for (const file of Array.from(files)) await api.uploadAsset(projectId, file);
      await loadAssets();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  if (projects.length === 0 && !error)
    return <p className="px-6 py-6 text-[13px] text-muted md:px-8">Creative Studio works inside projects. Ask a project admin to add you to one.</p>;

  return (
    <div className="grid gap-6 px-6 py-6 md:px-8 xl:grid-cols-[380px_1fr]">
      <section aria-label="Create" className="space-y-4">
        <label className="grid gap-1.5 text-[13px] font-medium">
          Project
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-full">
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </label>
        {error && <Alert>{error}</Alert>}
        {imageModels.length === 0 ? (
          <Alert>No image model is available to you yet. A Super Admin can add one under Models (capability: Image generation).</Alert>
        ) : (
          <form onSubmit={generate} aria-label="Generate image" className="grid gap-3 rounded-xl border border-line bg-surface p-4">
            <label className="grid gap-1.5 text-[13px] font-medium">
              Prompt
              <textarea name="prompt" required minLength={3} maxLength={2000} rows={4} className={cn(inputClass, 'h-auto py-2')} placeholder="What should the image show?" />
            </label>
            <fieldset className="grid gap-1.5">
              <legend className="mb-1 text-[13px] font-medium">Aspect ratio</legend>
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(ASPECT_RATIOS) as AspectRatio[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={aspect === r}
                    onClick={() => setAspect(r)}
                    className={cn('rounded-md border px-2 py-1 text-xs', aspect === r ? 'border-accent bg-accent/10 text-fg' : 'border-line text-muted hover:text-fg')}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="grid gap-1.5 text-[13px] font-medium">
              Model
              <Select name="modelId" className="w-full">
                {imageModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" name="brandGuidelines" defaultChecked className="mt-0.5 accent-[var(--color-accent)]" />
              <span>
                Apply the project&apos;s brand guidelines
                <span className="block text-xs text-muted">Visual rules (colour, imagery, logo, style) are added to the prompt.</span>
              </span>
            </label>
            <Field name="campaign" label="Campaign or brief (optional)" maxLength={500} placeholder="e.g. Spring sale, audience: students" />
            <details className="text-[13px]">
              <summary className="cursor-pointer text-muted">More options</summary>
              <div className="mt-3 grid gap-3">
                <Field name="negativePrompt" label="Avoid (negative prompt)" maxLength={500} hint="Not every model uses this." />
                <Field name="title" label="Title" maxLength={120} />
                <Field name="seed" label="Seed" type="number" min={0} hint="Same seed + prompt gives similar results on models that support it." />
              </div>
            </details>
            <Button type="submit" disabled={sending || !projectId}>
              {sending && <Loader2 className="animate-spin" aria-hidden />} Generate
            </Button>
          </form>
        )}
        {jobs.length > 0 && (
          <div>
            <h2 className="mb-2 text-[13px] font-semibold">Recent requests</h2>
            <ul className="space-y-2" aria-label="Recent requests">
              {jobs.slice(0, 8).map((j) => (
                <li key={j.id} className="flex items-start gap-2 rounded-lg border border-line bg-surface p-2.5 text-[13px]">
                  {busy(j) && <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-accent" aria-hidden />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate">{j.prompt}</p>
                    <p className={cn('text-xs', j.status === 'FAILED' ? 'text-danger' : 'text-muted')}>
                      {STATUS_LABEL[j.status]}
                      {j.kind !== 'GENERATE' && ` · ${j.kind === 'EDIT' ? 'edit' : 'variation'}`}
                      {j.error && `: ${j.error}`}
                    </p>
                  </div>
                  {busy(j) && (
                    <Button variant="ghost" size="icon" aria-label="Cancel" onClick={() => api.cancelCreativeJob(j.id).then((u) => setJobs((cur) => cur.map((x) => (x.id === u.id ? u : x))))}>
                      <X aria-hidden />
                    </Button>
                  )}
                  {j.resultAssetId && (
                    <Button variant="outline" size="sm" onClick={() => setOpen(j.resultAssetId)}>
                      Open
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section aria-label="Library" className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <form
            role="search"
            className="relative min-w-48 flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              setFilters((f) => ({ ...f, q: String(new FormData(e.currentTarget).get('q') ?? '') }));
            }}
          >
            <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted" aria-hidden />
            <input name="q" aria-label="Search images" placeholder="Search titles, prompts and tags" className={cn(inputClass, 'pl-8')} />
          </form>
          <Select aria-label="Kind" value={filters.kind} onChange={(e) => setFilters((f) => ({ ...f, kind: e.target.value }))}>
            <option value="">All kinds</option>
            {Object.entries(KIND_LABEL).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
          <Select aria-label="Show" value={filters.archived} onChange={(e) => setFilters((f) => ({ ...f, archived: e.target.value }))}>
            <option value="false">Active</option>
            <option value="true">Archived</option>
          </Select>
          {filters.tag && (
            <Button variant="outline" size="sm" onClick={() => setFilters((f) => ({ ...f, tag: '' }))}>
              Tag: {filters.tag} <X aria-hidden />
            </Button>
          )}
          <input ref={fileInput} id="asset-upload" type="file" accept="image/png,image/jpeg,image/webp" multiple className="sr-only" onChange={(e) => upload(e.target.files)} />
          <label htmlFor="asset-upload" className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-line px-3 text-[13px] font-medium hover:bg-surface-2">
            <Upload className="size-4" aria-hidden /> Upload
          </label>
        </div>
        {assets?.length === 0 && <p className="text-[13px] text-muted">No images here yet.</p>}
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-4" aria-label="Images">
          {assets?.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => setOpen(a.id)} className="group block w-full overflow-hidden rounded-xl border border-line bg-surface text-left focus-visible:ring-3 focus-visible:ring-ring">
                <img src={api.assetUrl(a.id)} alt={a.title} loading="lazy" className="aspect-square w-full bg-surface-2 object-cover transition-opacity group-hover:opacity-90" />
                <div className="p-2">
                  <p className="truncate text-[13px] font-medium">{a.title}</p>
                  <p className="truncate text-xs text-muted">
                    {KIND_LABEL[a.kind]}
                    {a.version > 1 && ` · v${a.version}`} · {a.projectName}
                  </p>
                </div>
              </button>
            </li>
          ))}
        </ul>
        {cursor && (
          <Button variant="outline" onClick={() => loadAssets(true)}>
            Load more
          </Button>
        )}
      </section>

      {open && (
        <AssetPanel
          id={open}
          models={models}
          onClose={() => setOpen(null)}
          onOpen={setOpen}
          onTag={(tag) => {
            setOpen(null);
            setFilters((f) => ({ ...f, tag }));
          }}
          onChanged={() => void loadAssets()}
          onJob={(job) => setJobs((cur) => [job, ...cur])}
        />
      )}
    </div>
  );
}
