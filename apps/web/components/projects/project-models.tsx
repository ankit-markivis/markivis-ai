'use client';

import type { ProjectDetail, ProjectModelOption } from '@companyai/shared';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '../ui/button';
import { Alert } from '../ui/field';
import { Tag } from './labels';

/**
 * Which AI models this project's data may be sent to. Empty = every model the person's role allows.
 * Only organization project managers can change it; the API enforces that, this is just the screen.
 */
export function ProjectModels({ project, onSaved }: { project: ProjectDetail; onSaved: () => unknown }) {
  const manage = project.access.canManageAdmins;
  const [registry, setRegistry] = useState<ProjectModelOption[] | null>(null);
  const [picked, setPicked] = useState<string[]>(project.allowedModelIds);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => setPicked(project.allowedModelIds), [project.allowedModelIds]);
  useEffect(() => {
    if (manage) api.projectModelRegistry().then(setRegistry, (e: Error) => setError(e.message));
  }, [manage]);

  const dirty = [...picked].sort().join() !== [...project.allowedModelIds].sort().join();
  async function save() {
    setError(null);
    setSaving(true);
    try {
      await api.updateProject(project.id, { allowedModelIds: picked });
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const summary = project.allowedModelIds.length
    ? `Only ${project.allowedModelIds.length} approved model${project.allowedModelIds.length === 1 ? '' : 's'} can read this project's chats, documents (including indexing) and images.`
    : "No restriction: any model a person's role allows can be used for this project.";

  return (
    <div className="grid gap-3 text-[13px]">
      <p className={project.allowedModelIds.length ? 'font-medium' : 'text-muted'}>{summary}</p>
      {!manage && <p className="text-xs text-muted">Only project managers can change this.</p>}
      {manage && (
        <>
          {error && <Alert>{error}</Alert>}
          <p className="text-xs text-muted">
            Tick the models this project may use. Leave everything unticked for no restriction. Use this to keep confidential work on providers you trust. Include an embedding model, or this project's documents get keyword search only (their text is never sent to an unapproved embedding model).
          </p>
          {registry?.length === 0 && <p className="text-xs text-muted">No models are registered yet.</p>}
          <ul className="grid gap-1.5">
            {registry?.map((m) => (
              <li key={m.id}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={picked.includes(m.id)}
                    onChange={(e) => setPicked(e.target.checked ? [...picked, m.id] : picked.filter((x) => x !== m.id))}
                    className="accent-[var(--color-accent)]"
                  />
                  <span className="font-medium">{m.label}</span>
                  <span className="text-xs text-muted">{m.provider}</span>
                  {m.capabilities.filter((c) => c === 'CHAT' || c === 'IMAGE' || c === 'VISION' || c === 'EMBEDDING').map((c) => (
                    <Tag key={c}>{c.toLowerCase()}</Tag>
                  ))}
                </label>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void save()} disabled={!dirty || saving}>
              Save approved models
            </Button>
            {!!picked.length && (
              <Button size="sm" variant="ghost" onClick={() => setPicked([])}>
                Clear (no restriction)
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
