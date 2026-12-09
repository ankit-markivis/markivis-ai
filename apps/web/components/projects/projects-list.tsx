'use client';

import type { ProjectSummary } from '@companyai/shared';
import { FolderKanban, Plus, Users } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '../ui/button';
import { Alert } from '../ui/field';
import { KIND_LABEL, PROJECT_ROLE_LABEL, StatusBadge, Tag } from './labels';
import { ProjectForm } from './project-form';

export function ProjectsList({ canCreate }: { canCreate: boolean }) {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [depts, setDepts] = useState<{ id: string; name: string }[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.projects(), api.departments()])
      .then(([p, d]) => {
        setProjects(p);
        setDepts(d);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  return (
    <div className="space-y-4 px-6 py-6 md:px-8">
      {canCreate && !creating && (
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden /> New project
        </Button>
      )}
      {error && <Alert>{error}</Alert>}
      {creating && (
        <ProjectForm
          depts={depts}
          submitLabel="Create project"
          onCancel={() => setCreating(false)}
          onSubmit={async (v) => {
            setError(null);
            try {
              const p = await api.createProject({ name: v.name, kind: v.kind, clientName: v.clientName, description: v.description, departmentIds: v.departmentIds });
              router.push(`/projects/${p.id}`);
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        />
      )}
      {projects?.length === 0 && !creating && (
        <div className="mx-auto mt-12 max-w-sm text-center">
          <FolderKanban className="mx-auto size-6 text-muted" aria-hidden />
          <p className="mt-3 text-[13px] text-muted">
            {canCreate ? 'No projects yet. Create the first one.' : 'You are not a member of any project yet. Ask a Super Admin or project admin to add you.'}
          </p>
        </div>
      )}
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Projects">
        {projects?.map((p) => (
          <li key={p.id}>
            <Link href={`/projects/${p.id}`} className="block h-full rounded-xl border border-line bg-surface p-4 transition-colors hover:border-accent/50 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{p.name}</p>
                  <p className="truncate text-xs text-muted">{p.clientName ?? 'Internal project'}</p>
                </div>
                <StatusBadge status={p.status} />
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <Tag>{KIND_LABEL[p.kind]}</Tag>
                {p.departments.map((d) => (
                  <Tag key={d.id}>{d.name}</Tag>
                ))}
              </div>
              <div className="mt-4 flex items-center justify-between text-xs text-muted">
                <span className="inline-flex items-center gap-1">
                  <Users className="size-3.5" aria-hidden /> {p.memberCount}
                </span>
                <span>{p.myRole ? PROJECT_ROLE_LABEL[p.myRole] : 'Super Admin'}</span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
