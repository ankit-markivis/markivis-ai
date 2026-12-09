'use client';

import { GUIDELINE_SCOPES, type GuidelineScope, type GuidelineSummary, type ProjectSummary } from '@companyai/shared';
import { BookOpenCheck, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Button } from '../ui/button';
import { Alert, Field, Select } from '../ui/field';
import { Tag } from '../projects/labels';
import { SCOPE_LABEL } from './labels';

const GROUPS: { title: string; scopes: GuidelineScope[] }[] = [
  { title: 'Company', scopes: ['GLOBAL'] },
  { title: 'Departments', scopes: ['DEPARTMENT'] },
  { title: 'Projects', scopes: ['PROJECT', 'PROJECT_DEPARTMENT'] },
];

function CreateForm({ canPublish, onCancel }: { canPublish: boolean; onCancel: () => void }) {
  const router = useRouter();
  const [scope, setScope] = useState<GuidelineScope>(canPublish ? 'GLOBAL' : 'PROJECT');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [depts, setDepts] = useState<{ id: string; name: string }[]>([]);
  const [projectId, setProjectId] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([api.projects(), api.departments()]).then(([p, d]) => {
      // Project admins can only create guidelines for projects they administer; the API enforces it.
      setProjects(canPublish ? p : p.filter((x) => x.myRole === 'ADMIN'));
      setDepts(d);
    }, (e: Error) => setError(e.message));
  }, [canPublish]);

  const needsProject = scope === 'PROJECT' || scope === 'PROJECT_DEPARTMENT';
  const needsDept = scope === 'DEPARTMENT' || scope === 'PROJECT_DEPARTMENT';
  const deptOptions = scope === 'PROJECT_DEPARTMENT' ? (projects.find((p) => p.id === projectId)?.departments ?? []) : depts;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError(null);
    try {
      const g = await api.createGuideline({
        scope,
        title: String(f.get('title')),
        projectId: needsProject ? projectId || null : null,
        departmentId: needsDept ? String(f.get('departmentId') || '') || null : null,
      });
      router.push(`/guidelines/${g.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={submit} aria-label="New guideline" className="grid max-w-xl gap-3 rounded-xl border border-line bg-surface p-4">
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-1.5">
        <label htmlFor="g-scope" className="text-[13px] font-medium">Applies to</label>
        <Select id="g-scope" value={scope} onChange={(e) => setScope(e.target.value as GuidelineScope)} className="w-full">
          {GUIDELINE_SCOPES.filter((s) => canPublish || s === 'PROJECT' || s === 'PROJECT_DEPARTMENT').map((s) => (
            <option key={s} value={s}>
              {s === 'GLOBAL' ? 'The whole company' : s === 'DEPARTMENT' ? 'A department' : s === 'PROJECT' ? 'A project' : "One department's work in a project"}
            </option>
          ))}
        </Select>
      </div>
      {needsProject && (
        <div className="grid gap-1.5">
          <label htmlFor="g-project" className="text-[13px] font-medium">Project</label>
          <Select id="g-project" required value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-full">
            <option value="" disabled>Choose…</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </Select>
        </div>
      )}
      {needsDept && (
        <div className="grid gap-1.5">
          <label htmlFor="g-dept" className="text-[13px] font-medium">Department</label>
          <Select id="g-dept" name="departmentId" required defaultValue="" key={`${scope}:${projectId}`} className="w-full">
            <option value="" disabled>{deptOptions.length ? 'Choose…' : 'No departments available'}</option>
            {deptOptions.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </Select>
        </div>
      )}
      <Field name="title" label="Title" required minLength={2} maxLength={120} placeholder="e.g. Brand and tone" />
      <div className="flex gap-2">
        <Button type="submit">Create</Button>
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

export function GuidelinesList({ canPublish, canPropose }: { canPublish: boolean; canPropose: boolean }) {
  const [items, setItems] = useState<GuidelineSummary[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.guidelines().then(setItems, (e: Error) => setError(e.message));
  }, []);

  return (
    <div className="space-y-6 px-6 py-6 md:px-8">
      {(canPublish || canPropose) && !creating && (
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden /> New guideline
        </Button>
      )}
      {creating && <CreateForm canPublish={canPublish} onCancel={() => setCreating(false)} />}
      {error && <Alert>{error}</Alert>}
      {items?.length === 0 && (
        <div className="mx-auto mt-12 max-w-sm text-center">
          <BookOpenCheck className="mx-auto size-6 text-muted" aria-hidden />
          <p className="mt-3 text-[13px] text-muted">No guidelines yet.</p>
        </div>
      )}
      {GROUPS.map(({ title, scopes }) => {
        const group = items?.filter((g) => scopes.includes(g.scope)) ?? [];
        if (!group.length) return null;
        return (
          <section key={title} aria-label={title} className="space-y-2">
            <h2 className="text-[13px] font-semibold text-muted">{title}</h2>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {group.map((g) => (
                <li key={g.id}>
                  <Link href={`/guidelines/${g.id}`} className="block h-full rounded-xl border border-line bg-surface p-4 transition-colors hover:border-accent/50 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
                    <p className="truncate font-semibold">{g.title}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <Tag>{SCOPE_LABEL[g.scope]}</Tag>
                      {g.project && <Tag>{g.project.name}</Tag>}
                      {g.department && <Tag>{g.department.name}</Tag>}
                    </div>
                    <p className="mt-3 text-xs text-muted">
                      {g.published ? `v${g.published.version} published` : 'Not published yet'}
                      {g.hasDraft && ' · draft in progress'}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
