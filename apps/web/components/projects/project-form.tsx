'use client';

import { PROJECT_KINDS, PROJECT_STATUSES, type ProjectDetail, type ProjectKind, type ProjectStatus } from '@companyai/shared';
import { useId, useState, type FormEvent } from 'react';
import { Button } from '../ui/button';
import { Field, inputClass, Select } from '../ui/field';
import { KIND_LABEL, STATUS_LABEL } from './labels';

export interface ProjectFormValues {
  name: string;
  kind: ProjectKind;
  clientName: string | null;
  description: string | null;
  status?: ProjectStatus;
  departmentIds: string[];
}

/** Create and edit form. Status is only offered when editing. */
export function ProjectForm({
  initial,
  depts,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: ProjectDetail;
  depts: { id: string; name: string }[];
  submitLabel: string;
  onSubmit: (v: ProjectFormValues) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [kind, setKind] = useState<ProjectKind>(initial?.kind ?? 'CLIENT');
  const selected = new Set(initial?.departments.map((d) => d.id));

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    onSubmit({
      name: String(f.get('name')),
      kind,
      clientName: kind === 'CLIENT' ? String(f.get('clientName') ?? '') : null,
      description: String(f.get('description') ?? ''),
      status: initial ? (f.get('status') as ProjectStatus) : undefined,
      departmentIds: f.getAll('departments').map(String),
    });
  }

  return (
    <form onSubmit={submit} aria-label={initial ? 'Edit project' : 'New project'} className="grid gap-4 rounded-xl border border-line bg-surface p-5 md:grid-cols-2">
      <Field label="Project name" name="name" required minLength={2} maxLength={120} defaultValue={initial?.name} />
      <fieldset className="grid content-start gap-1.5">
        <legend className="mb-1.5 text-[13px] font-medium">Type</legend>
        <div className="flex gap-2">
          {PROJECT_KINDS.map((k) => (
            <label key={k} className="flex cursor-pointer items-center gap-2 rounded-md border border-line px-3 py-1.5 text-[13px] has-[:checked]:border-accent has-[:checked]:bg-accent/10">
              <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="accent-[var(--accent)]" />
              {KIND_LABEL[k]}
            </label>
          ))}
        </div>
      </fieldset>
      {kind === 'CLIENT' && <Field label="Client name" name="clientName" required maxLength={120} defaultValue={initial?.clientName ?? ''} />}
      {initial && (
        <div className="grid content-start gap-1.5">
          <label htmlFor={`${id}-status`} className="text-[13px] font-medium">Status</label>
          <Select id={`${id}-status`} name="status" defaultValue={initial.status} className="w-full">
            {PROJECT_STATUSES.map((s) => (
              <option key={s} value={s}>{STATUS_LABEL[s]}</option>
            ))}
          </Select>
        </div>
      )}
      <div className="grid gap-1.5 md:col-span-2">
        <label htmlFor={`${id}-desc`} className="text-[13px] font-medium">Description</label>
        <textarea id={`${id}-desc`} name="description" rows={3} maxLength={4000} defaultValue={initial?.description ?? ''} className={`${inputClass} h-auto py-2`} />
      </div>
      <fieldset className="md:col-span-2">
        <legend className="mb-2 text-[13px] font-medium">Departments</legend>
        <div className="flex flex-wrap gap-2">
          {depts.map((d) => (
            <label key={d.id} className="flex cursor-pointer items-center gap-2 rounded-md border border-line px-2.5 py-1.5 text-[13px] has-[:checked]:border-accent has-[:checked]:bg-accent/10">
              <input type="checkbox" name="departments" value={d.id} defaultChecked={selected.has(d.id)} className="accent-[var(--accent)]" />
              {d.name}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex gap-2 md:col-span-2">
        <Button type="submit">{submitLabel}</Button>
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
