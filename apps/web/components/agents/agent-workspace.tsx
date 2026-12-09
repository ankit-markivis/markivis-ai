'use client';

import {
  AGENT_TOOLS,
  type AgentDetail,
  type AgentShareTarget,
  type AgentSharePermission,
  type AgentToolKey,
  type AgentVersionView,
  type ChatModelOption,
  type CreateAgentInput,
  type ProjectSummary,
} from '@companyai/shared';
import { History, MessageSquare, Share2, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { Button } from '../ui/button';
import { Alert, Field, inputClass, Select } from '../ui/field';
import { Tag } from '../projects/labels';
import { Panel } from '../projects/project-workspace';
import { ACCESS_LABEL } from './agents-list';

type Values = CreateAgentInput;
const TOOL_KEYS = Object.keys(AGENT_TOOLS) as AgentToolKey[];
const TARGET_LABEL: Record<AgentShareTarget, string> = { USER: 'Person', PROJECT: 'Project', DEPARTMENT: 'Department' };

const valuesOf = (a: AgentDetail | null): Values => ({
  name: a?.name ?? '',
  description: a?.description ?? null,
  instructions: a?.instructions ?? '',
  conversationStarters: a?.conversationStarters ?? [],
  projectId: a?.project?.id ?? null,
  tools: a?.tools ?? [],
  modelId: a?.model?.id ?? null,
});

function AgentForm({
  agent,
  projects,
  submitLabel,
  onSubmit,
}: {
  agent: AgentDetail | null;
  projects: ProjectSummary[];
  submitLabel: string;
  onSubmit: (v: Values) => Promise<void>;
}) {
  const [v, setV] = useState<Values>(() => valuesOf(agent));
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Values>) => setV((cur) => ({ ...cur, ...patch }));
  const [models, setModels] = useState<ChatModelOption[]>([]);
  useEffect(() => {
    api.chatModels().then(setModels, () => undefined);
  }, []);
  // An agent may be linked to a project this editor cannot see: keep it selectable without revealing its name.
  const hiddenProject = agent?.project && agent.project.name === null ? agent.project.id : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await onSubmit({ ...v, conversationStarters: v.conversationStarters.map((s) => s.trim()).filter(Boolean), tools: v.projectId ? v.tools : v.tools.filter((t) => !AGENT_TOOLS[t].needsProject) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label="Agent" className="grid gap-4">
      <Field label="Name" required minLength={2} maxLength={80} value={v.name} onChange={(e) => set({ name: e.target.value })} />
      <Field label="Short description" maxLength={300} value={v.description ?? ''} onChange={(e) => set({ description: e.target.value })} hint="Shown on the agent card." />
      <div className="grid gap-1.5">
        <label htmlFor="agent-instructions" className="text-[13px] font-medium">Instructions</label>
        <textarea
          id="agent-instructions"
          required
          minLength={10}
          maxLength={8000}
          rows={10}
          value={v.instructions}
          onChange={(e) => set({ instructions: e.target.value })}
          aria-describedby="agent-instructions-hint"
          className={`${inputClass} h-auto py-2 leading-relaxed`}
          placeholder="You help the team write creative briefs. Always ask for the audience and goal first…"
        />
        <p id="agent-instructions-hint" className="text-xs text-muted">
          What the agent does, how it answers, what to avoid. Never put passwords or secrets here: everyone you share with can read the instructions.
        </p>
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="agent-starters" className="text-[13px] font-medium">Conversation starters</label>
        <textarea
          id="agent-starters"
          rows={3}
          value={v.conversationStarters.join('\n')}
          onChange={(e) => set({ conversationStarters: e.target.value.split('\n').slice(0, 4) })}
          aria-describedby="agent-starters-hint"
          className={`${inputClass} h-auto py-2`}
        />
        <p id="agent-starters-hint" className="text-xs text-muted">Up to 4, one per line.</p>
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="agent-project" className="text-[13px] font-medium">Project</label>
        <Select id="agent-project" className="w-full" value={v.projectId ?? ''} onChange={(e) => set({ projectId: e.target.value || null })}>
          <option value="">No project</option>
          {hiddenProject && <option value={hiddenProject}>A project you cannot access</option>}
          {projects.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </Select>
        <p className="text-xs text-muted">Project tools work only for people who can access this project.</p>
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="agent-model" className="text-[13px] font-medium">Model</label>
        <Select id="agent-model" className="w-full" value={v.modelId ?? ''} onChange={(e) => set({ modelId: e.target.value || null })}>
          <option value="">Chat default</option>
          {agent?.model && !models.some((m) => m.id === agent.model!.id) && <option value={agent.model.id}>{agent.model.label} (unavailable)</option>}
          {models.map((m) => (
            <option key={m.id} value={m.id}>{m.label}</option>
          ))}
        </Select>
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 text-[13px] font-medium">Tools</legend>
        {TOOL_KEYS.map((t) => {
          const tool = AGENT_TOOLS[t];
          const blocked = tool.needsProject && !v.projectId;
          return (
            <label key={t} className={`flex gap-2.5 rounded-lg border border-line p-3 ${blocked ? 'opacity-60' : ''}`}>
              <input
                type="checkbox"
                className="mt-0.5 accent-[var(--color-accent)]"
                disabled={blocked}
                checked={v.tools.includes(t) && !blocked}
                onChange={(e) => set({ tools: e.target.checked ? [...v.tools, t] : v.tools.filter((x) => x !== t) })}
              />
              <span>
                <span className="text-[13px] font-medium">{tool.label}</span> {tool.phase > 6 && <span className="text-xs text-muted">· works from Phase {tool.phase}</span>}
                <span className="block text-xs text-muted">{blocked ? 'Link a project first.' : tool.description}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      <div>
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : submitLabel}</Button>
      </div>
    </form>
  );
}

function ReadOnly({ a }: { a: AgentDetail }) {
  return (
    <Panel title="Instructions">
      <p className="text-[13px] leading-relaxed whitespace-pre-wrap">{a.instructions}</p>
      {a.conversationStarters.length > 0 && (
        <ul className="mt-4 flex flex-wrap gap-2" aria-label="Conversation starters">
          {a.conversationStarters.map((s) => (
            <li key={s} className="rounded-full border border-line px-3 py-1 text-xs">{s}</li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex flex-wrap gap-1.5">
        {a.project && <Tag>{a.project.name ?? 'Restricted project'}</Tag>}
        {a.tools.map((t) => (
          <Tag key={t}>{AGENT_TOOLS[t].label}</Tag>
        ))}
      </div>
    </Panel>
  );
}

function SharingPanel({ a, run }: { a: AgentDetail; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [type, setType] = useState<AgentShareTarget>('USER');
  const [people, setPeople] = useState<{ id: string; name: string; email: string }[]>([]);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [depts, setDepts] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    Promise.all([api.directory(), api.projects(), api.departments()]).then(([u, p, d]) => {
      setPeople(u);
      setProjects(p);
      setDepts(d);
    }, () => undefined);
  }, []);

  const shared = new Set(a.shares?.map((s) => s.target.id));
  const options = (type === 'USER' ? people.filter((u) => u.id !== a.owner.id).map((u) => ({ id: u.id, name: `${u.name} (${u.email})` })) : type === 'PROJECT' ? projects : depts).filter(
    (o) => !shared.has(o.id),
  );

  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const targetId = String(f.get('targetId') ?? '');
    if (targetId) void run(() => api.shareAgent(a.id, { targetType: type, targetId, permission: (f.get('permission') as AgentSharePermission) ?? 'USE' }));
  }

  return (
    <Panel title="Sharing">
      <ul className="space-y-2" aria-label="Shared with">
        {!a.shares?.length && <li className="text-xs text-muted">Only you can see this agent.</li>}
        {a.shares?.map((s) => (
          <li key={s.id} className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium">{s.target.name}</p>
              <p className="text-xs text-muted">{TARGET_LABEL[s.targetType]}</p>
            </div>
            {s.targetType === 'USER' ? (
              <Select
                aria-label={`Access for ${s.target.name}`}
                className="h-7 text-xs"
                value={s.permission}
                onChange={(e) => run(() => api.shareAgent(a.id, { targetType: 'USER', targetId: s.target.id, permission: e.target.value as AgentSharePermission }))}
              >
                <option value="USE">Can use</option>
                <option value="EDIT">Can edit</option>
              </Select>
            ) : (
              <span className="text-xs text-muted">Can use</span>
            )}
            <Button variant="ghost" size="icon" aria-label={`Stop sharing with ${s.target.name}`} onClick={() => run(() => api.unshareAgent(a.id, s.id))}>
              <X aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} aria-label="Share agent" className="mt-4 grid gap-2 border-t border-line pt-4">
        <Select aria-label="Share with" value={type} onChange={(e) => setType(e.target.value as AgentShareTarget)} className="w-full">
          <option value="USER">A person</option>
          <option value="PROJECT">Everyone in a project</option>
          <option value="DEPARTMENT">Everyone in a department</option>
        </Select>
        <Select key={type} name="targetId" aria-label={TARGET_LABEL[type]} defaultValue="" className="w-full">
          <option value="" disabled>{options.length ? 'Choose…' : 'Nothing left to share with'}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>{o.name}</option>
          ))}
        </Select>
        <div className="flex gap-2">
          {type === 'USER' && (
            <Select name="permission" aria-label="Permission" defaultValue="USE" className="flex-1">
              <option value="USE">Can use</option>
              <option value="EDIT">Can edit</option>
            </Select>
          )}
          <Button type="submit" disabled={!options.length} className="flex-1">
            <Share2 aria-hidden /> Share
          </Button>
        </div>
        <p className="text-xs text-muted">Project and department shares follow membership: people who leave lose access.</p>
      </form>
    </Panel>
  );
}

function VersionsPanel({ a, run }: { a: AgentDetail; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [versions, setVersions] = useState<AgentVersionView[] | null>(null);
  useEffect(() => {
    api.agentVersions(a.id).then(setVersions, () => setVersions([]));
  }, [a.id, a.currentVersion]);
  return (
    <Panel title="History">
      <ul className="space-y-2" aria-label="Versions">
        {versions?.map((v) => (
          <li key={v.version} className="flex items-center gap-2">
            <History className="size-3.5 shrink-0 text-muted" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium">
                Version {v.version} {v.version === a.currentVersion && <span className="font-normal text-muted">· current</span>}
              </p>
              <p className="truncate text-xs text-muted">
                {v.editedBy} · {new Date(v.createdAt).toLocaleString()}
              </p>
            </div>
            {v.version !== a.currentVersion && (
              <Button variant="outline" size="sm" onClick={() => run(() => api.restoreAgentVersion(a.id, v.version))}>
                Restore
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** `id === null` = building a new agent. All rights shown here are decided by the API. */
export function AgentWorkspace({ id }: { id: string | null }) {
  const router = useRouter();
  const [a, setA] = useState<AgentDetail | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [notFound, setNotFound] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const [agent, p] = await Promise.all([id ? api.agent(id) : Promise.resolve(null), api.projects()]);
      setA(agent);
      setProjects(p);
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
    setSaved(false);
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
        <h1 className="text-base font-semibold">Agent not found</h1>
        <p className="mt-1 text-[13px] text-muted">It does not exist, was deleted, or is not shared with you.</p>
        <Link href="/agents" className="mt-4 inline-block text-[13px] text-accent underline">Back to agents</Link>
      </div>
    );
  }
  if (id && !a) return <p className="px-8 py-6 text-[13px] text-muted">{error ?? 'Loading…'}</p>;

  const access = a?.access;
  return (
    <>
      <header className="border-b border-line px-6 py-5 md:px-8">
        <Link href="/agents" className="text-xs text-muted hover:text-fg">Agents</Link>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">{a ? a.name : 'New agent'}</h1>
            {a && (
              <p className="mt-1 text-xs text-muted">
                By {a.owner.name} · {ACCESS_LABEL[a.access.level]} · version {a.currentVersion}
              </p>
            )}
          </div>
          {access?.canDelete &&
            (confirmDelete ? (
              <div className="flex gap-2">
                <Button variant="danger" onClick={() => run(async () => { await api.deleteAgent(a!.id); router.push('/agents'); })}>Confirm delete</Button>
                <Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button>
              </div>
            ) : (
              <Button variant="ghost" onClick={() => setConfirmDelete(true)} aria-label="Delete agent">
                <Trash2 aria-hidden />
              </Button>
            ))}
        </div>
      </header>

      <div className="space-y-4 px-6 py-6 md:px-8">
        {error && <Alert>{error}</Alert>}
        {saved && <Alert tone="success">Saved as a new version.</Alert>}
        <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
          <div className="space-y-4">
            {!a || access?.canEdit ? (
              <Panel title={a ? 'Configure' : 'Build your agent'}>
                <AgentForm
                  key={a ? `${a.id}:${a.currentVersion}` : 'new'}
                  agent={a}
                  projects={projects}
                  submitLabel={a ? 'Save changes' : 'Create agent'}
                  onSubmit={async (v) => {
                    setError(null);
                    try {
                      if (!a) {
                        const created = await api.createAgent(v);
                        router.push(`/agents/${created.id}`);
                        return;
                      }
                      setA(await api.updateAgent(a.id, v));
                      setSaved(true);
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }}
                />
              </Panel>
            ) : (
              <ReadOnly a={a} />
            )}
          </div>
          <div className="space-y-4">
            {a && (
              <Panel title="Try it">
                <Link href={`/chat?agent=${a.id}`} className="flex gap-3 rounded-lg border border-line p-3 hover:bg-surface-2">
                  <MessageSquare className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                  <span>
                    <span className="block text-[13px] font-medium">Chat with this agent</span>
                    <span className="block text-xs text-muted">It runs with your permissions{a.model ? ` on ${a.model.label}` : ''}.</span>
                  </span>
                </Link>
              </Panel>
            )}
            {a?.access.canShare && <SharingPanel a={a} run={run} />}
            {a?.access.canEdit && <VersionsPanel a={a} run={run} />}
          </div>
        </div>
      </div>
    </>
  );
}
