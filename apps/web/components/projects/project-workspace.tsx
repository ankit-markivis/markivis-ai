'use client';

import type { ProjectDetail, ProjectRole, UserSummary } from '@companyai/shared';
import { MessageSquare, Pencil, Trash2, UserPlus, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '@/lib/api';
import { Button } from '../ui/button';
import { Alert, Select } from '../ui/field';
import { KIND_LABEL, PROJECT_ROLE_LABEL, StatusBadge, Tag } from './labels';
import { ProjectGuidelines } from '../guidelines/project-guidelines';
import { ProjectForm } from './project-form';
import { ProjectDocuments } from '../documents/project-documents';
import { ProjectModels } from './project-models';

export function Panel({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-surface">
      <header className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        {action}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

export function ProjectWorkspace({ id }: { id: string }) {
  const router = useRouter();
  const [p, setP] = useState<ProjectDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [depts, setDepts] = useState<{ id: string; name: string }[]>([]);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const project = await api.project(id);
      setP(project);
      if (project.access.canEdit) setDepts(await api.departments());
      if (project.access.canManageMembers) setUsers(await api.users());
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setNotFound(true);
      else setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (notFound) {
    return (
      <div className="mx-auto mt-16 max-w-sm px-6 text-center">
        <h1 className="text-base font-semibold">Project not found</h1>
        <p className="mt-1 text-[13px] text-muted">It does not exist, was deleted, or you are not a member.</p>
        <Link href="/projects" className="mt-4 inline-block text-[13px] text-accent underline">Back to projects</Link>
      </div>
    );
  }
  if (!p) return <p className="px-8 py-6 text-[13px] text-muted">{error ?? 'Loading…'}</p>;

  const { access } = p;
  const memberIds = new Set(p.members.map((m) => m.userId));
  const candidates = users.filter((u) => u.status === 'ACTIVE' && !memberIds.has(u.id));
  const canBeAdmin = (userId: string) => users.find((u) => u.id === userId)?.roles.some((r) => r === 'PROJECT_ADMIN' || r === 'SUPER_ADMIN');

  function addMember(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const userId = String(f.get('userId'));
    if (userId) void run(() => api.setMember(p!.id, userId, (f.get('role') as ProjectRole) ?? 'MEMBER'));
  }

  return (
    <>
      <header className="border-b border-line px-6 py-5 md:px-8">
        <Link href="/projects" className="text-xs text-muted hover:text-fg">Projects</Link>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">{p.name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <Tag>{KIND_LABEL[p.kind]}</Tag>
              {p.clientName && <span className="text-[13px] text-muted">{p.clientName}</span>}
              <StatusBadge status={p.status} />
              <span className="text-xs text-muted">· You: {access.role ? PROJECT_ROLE_LABEL[access.role] : 'Super Admin'}</span>
            </div>
          </div>
          <div className="flex gap-2">
            {access.canEdit && !editing && (
              <Button variant="outline" onClick={() => setEditing(true)}>
                <Pencil aria-hidden /> Edit
              </Button>
            )}
            {access.canDelete &&
              (confirmDelete ? (
                <>
                  <Button variant="danger" onClick={() => run(async () => { await api.deleteProject(p.id); router.push('/projects'); })}>
                    Confirm delete
                  </Button>
                  <Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button>
                </>
              ) : (
                <Button variant="ghost" onClick={() => setConfirmDelete(true)} aria-label="Delete project">
                  <Trash2 aria-hidden />
                </Button>
              ))}
          </div>
        </div>
      </header>

      <div className="space-y-4 px-6 py-6 md:px-8">
        {error && <Alert>{error}</Alert>}
        {editing && (
          <ProjectForm
            initial={p}
            depts={depts}
            submitLabel="Save changes"
            onCancel={() => setEditing(false)}
            onSubmit={(v) => run(async () => { await api.updateProject(p.id, v); setEditing(false); })}
          />
        )}
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <div className="space-y-4">
            <Panel title="Overview">
              <p className="text-[13px] whitespace-pre-wrap">{p.description || <span className="text-muted">No description yet.</span>}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {p.departments.length ? p.departments.map((d) => <Tag key={d.id}>{d.name}</Tag>) : <span className="text-xs text-muted">No departments assigned.</span>}
              </div>
            </Panel>
            <Panel title="Guidelines">
              <ProjectGuidelines projectId={p.id} departmentIds={p.departments.map((d) => d.id)} />
            </Panel>
            <Panel title="Approved AI models">
              <ProjectModels project={p} onSaved={load} />
            </Panel>
            <Panel title="Work with AI">
              <div className="grid gap-2">
                <Link href={`/chat?project=${p.id}`} className="flex gap-3 rounded-lg border border-line p-3 hover:bg-surface-2">
                  <MessageSquare className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                  <span>
                    <span className="block text-[13px] font-medium">Start project chat</span>
                    <span className="block text-xs text-muted">Answers follow this project's published guidelines and use its documents.</span>
                  </span>
                </Link>
              </div>
            </Panel>
            <ProjectDocuments projectId={p.id} />
          </div>

          <Panel title={`Members · ${p.members.length}`}>
            <ul className="space-y-2.5" aria-label="Members">
              {p.members.length === 0 && <li className="text-xs text-muted">No members yet.</li>}
              {p.members.map((m) => {
                const touchesAdmin = m.role === 'ADMIN';
                const canChange = touchesAdmin ? access.canManageAdmins : access.canManageMembers;
                return (
                  <li key={m.userId} className="flex items-center gap-2">
                    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-2 text-xs font-semibold">
                      {m.name.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium">
                        {m.name} {m.status === 'DISABLED' && <span className="text-xs font-normal text-muted">(disabled)</span>}
                      </p>
                      <p className="truncate text-xs text-muted">{m.email}</p>
                    </div>
                    {access.canManageAdmins && canBeAdmin(m.userId) ? (
                      <Select aria-label={`Project role for ${m.email}`} value={m.role} className="h-7 text-xs" onChange={(e) => run(() => api.setMember(p.id, m.userId, e.target.value as ProjectRole))}>
                        <option value="ADMIN">Admin</option>
                        <option value="MEMBER">Member</option>
                      </Select>
                    ) : (
                      <span className="text-xs text-muted">{PROJECT_ROLE_LABEL[m.role]}</span>
                    )}
                    {canChange && (
                      <Button variant="ghost" size="icon" aria-label={`Remove ${m.email}`} onClick={() => run(() => api.removeMember(p.id, m.userId))}>
                        <X aria-hidden />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            {access.canManageMembers && (
              <form onSubmit={addMember} aria-label="Add member" className="mt-4 grid gap-2 border-t border-line pt-4">
                <Select name="userId" aria-label="Person to add" className="w-full" defaultValue="">
                  <option value="" disabled>
                    {candidates.length ? 'Choose a person…' : 'Everyone is already a member'}
                  </option>
                  {candidates.map((u) => (
                    <option key={u.id} value={u.id}>{u.name} ({u.email})</option>
                  ))}
                </Select>
                <div className="flex gap-2">
                  {access.canManageAdmins && (
                    <Select name="role" aria-label="Project role" defaultValue="MEMBER" className="flex-1">
                      <option value="MEMBER">Member</option>
                      <option value="ADMIN">Project admin</option>
                    </Select>
                  )}
                  <Button type="submit" disabled={!candidates.length} className="flex-1">
                    <UserPlus aria-hidden /> Add
                  </Button>
                </div>
              </form>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
