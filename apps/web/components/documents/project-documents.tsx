'use client';

import { DOCUMENT_TYPES, type DocumentSearchHit, type DocumentView } from '@companyai/shared';
import { FileText, Search, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Panel } from '../projects/project-workspace';
import { Button } from '../ui/button';
import { Alert, inputClass } from '../ui/field';

const ACCEPT = Object.keys(DOCUMENT_TYPES).map((e) => `.${e}`).join(',');
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function SearchState({ d }: { d: DocumentView }) {
  if (d.status === 'FAILED') return <span className="text-danger">Could not be read: {d.error}</span>;
  if (d.status === 'PROCESSING') return <span>Reading…</span>;
  const semantic = d.chunkCount > 0 && d.embeddedCount === d.chunkCount;
  return <span>{semantic ? 'Searchable (keyword and meaning)' : 'Searchable (keyword)'}</span>;
}

/** The project's documents: upload, list, search, download, delete. The API checks project access on every call. */
export function ProjectDocuments({ projectId }: { projectId: string }) {
  const [docs, setDocs] = useState<DocumentView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<DocumentSearchHit[] | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(() => api.documents(projectId).then(setDocs, (e: Error) => setError(e.message)), [projectId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<unknown>) {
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

  const upload = (files: FileList | null) =>
    files?.length &&
    run(async () => {
      for (const f of Array.from(files)) await api.uploadDocument(projectId, f);
      if (input.current) input.current.value = '';
      await load();
    });

  function search(e: FormEvent) {
    e.preventDefault();
    if (q.trim().length >= 2) void run(async () => setHits(await api.searchDocuments(projectId, q.trim())));
  }

  return (
    <Panel
      title={`Documents${docs ? ` · ${docs.length}` : ''}`}
      action={
        <>
          <input ref={input} id="document-upload" type="file" multiple accept={ACCEPT} className="sr-only" onChange={(e) => upload(e.target.files)} disabled={busy} />
          <label htmlFor="document-upload" className={cn('inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-accent hover:underline', busy && 'pointer-events-none opacity-50')}>
            <Upload className="size-3.5" aria-hidden /> {busy ? 'Working…' : 'Upload document'}
          </label>
        </>
      }
    >
      <p className="mb-3 text-xs text-muted">PDF, Word (.docx), Excel (.xlsx), text, Markdown or CSV, up to 20 MB. Only people in this project can search or open them. Project chats use them as sources.</p>
      {error && <Alert>{error}</Alert>}
      {docs?.length === 0 && <p className="text-xs text-muted">No documents yet.</p>}
      {!!docs?.length && (
        <>
          <ul className="divide-y divide-line" aria-label="Documents">
            {docs.map((d) => (
              <li key={d.id} className="flex items-start gap-3 py-2.5">
                <FileText className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <a href={`/api/documents/${d.id}/file`} download className="block truncate text-[13px] font-medium hover:underline">{d.title}</a>
                  <p className="text-xs text-muted">
                    {size(d.sizeBytes)} · {d.uploadedBy.name} · <SearchState d={d} />
                  </p>
                </div>
                {d.canDelete && (
                  <Button variant="ghost" size="icon" aria-label={`Delete ${d.title}`} disabled={busy} onClick={() => run(async () => { await api.deleteDocument(d.id); setHits(null); await load(); })}>
                    <Trash2 aria-hidden />
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <form onSubmit={search} role="search" aria-label="Search documents" className="mt-3 flex gap-2">
            <label htmlFor="document-search" className="sr-only">Search documents</label>
            <input id="document-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search these documents…" maxLength={200} className={cn(inputClass, 'flex-1')} />
            <Button type="submit" variant="outline" disabled={busy || q.trim().length < 2} aria-label="Search">
              <Search aria-hidden />
            </Button>
          </form>
          {hits && (
            <ul className="mt-3 space-y-2" aria-label="Search results">
              {hits.length === 0 && <li className="text-xs text-muted">Nothing found.</li>}
              {hits.map((h, i) => (
                <li key={`${h.documentId}-${i}`} className="rounded-lg border border-line p-2.5">
                  <p className="text-xs font-medium">
                    {h.title}
                    {h.location && <span className="font-normal text-muted"> · {h.location}</span>}
                  </p>
                  <p className="mt-1 text-xs whitespace-pre-wrap text-muted">{h.snippet}</p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Panel>
  );
}
