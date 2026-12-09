'use client';

import { AGENT_TOOLS, type AgentSummary } from '@companyai/shared';
import { Plus, Share2, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { buttonClass } from '../ui/button';
import { Alert } from '../ui/field';
import { Tag } from '../projects/labels';

export const ACCESS_LABEL = { OWNER: 'Owner', EDIT: 'Can edit', USE: 'Can use', MODERATE: 'Moderator view' } as const;

function AgentCard({ a }: { a: AgentSummary }) {
  return (
    <Link href={`/agents/${a.id}`} className="block h-full rounded-xl border border-line bg-surface p-4 transition-colors hover:border-accent/50 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
      <div className="flex items-start gap-3">
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent/10 text-accent">
          <Sparkles className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="truncate font-semibold">{a.name}</p>
          <p className="line-clamp-2 text-xs text-muted">{a.description ?? 'No description'}</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {a.project && <Tag>{a.project.name ?? 'Restricted project'}</Tag>}
        {a.tools.map((t) => (
          <Tag key={t}>{AGENT_TOOLS[t].label}</Tag>
        ))}
      </div>
      <div className="mt-4 flex items-center justify-between text-xs text-muted">
        <span>{a.access.level === 'OWNER' ? 'You' : a.owner.name}</span>
        <span className="inline-flex items-center gap-1">
          {a.access.level === 'OWNER' ? (
            <>
              <Share2 className="size-3.5" aria-hidden /> {a.shareCount ? `Shared ${a.shareCount}×` : 'Private'}
            </>
          ) : (
            ACCESS_LABEL[a.access.level]
          )}
        </span>
      </div>
    </Link>
  );
}

function Section({ title, agents }: { title: string; agents: AgentSummary[] }) {
  if (!agents.length) return null;
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="text-[13px] font-semibold text-muted">{title}</h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {agents.map((a) => (
          <li key={a.id}>
            <AgentCard a={a} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AgentsList({ meId, canCreate }: { meId: string; canCreate: boolean }) {
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.agents().then(setAgents, (e: Error) => setError(e.message));
  }, []);

  const mine = agents?.filter((a) => a.owner.id === meId) ?? [];
  const shared = agents?.filter((a) => a.owner.id !== meId && a.access.level !== 'MODERATE') ?? [];
  const others = agents?.filter((a) => a.access.level === 'MODERATE') ?? [];

  return (
    <div className="space-y-6 px-6 py-6 md:px-8">
      {canCreate && (
        <Link href="/agents/new" className={buttonClass()}>
          <Plus aria-hidden /> New agent
        </Link>
      )}
      {error && <Alert>{error}</Alert>}
      {agents?.length === 0 && (
        <div className="mx-auto mt-12 max-w-sm text-center">
          <Sparkles className="mx-auto size-6 text-muted" aria-hidden />
          <p className="mt-3 text-[13px] text-muted">No agents yet. Build one, or ask a teammate to share theirs with you.</p>
        </div>
      )}
      <Section title="My agents" agents={mine} />
      <Section title="Shared with me" agents={shared} />
      <Section title="Other agents in the organization" agents={others} />
    </div>
  );
}
