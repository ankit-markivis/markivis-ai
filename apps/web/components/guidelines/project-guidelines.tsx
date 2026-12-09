'use client';

import type { GuidelineSummary, ResolvedContext } from '@companyai/shared';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '../ui/button';
import { Alert } from '../ui/field';
import { SCOPE_LABEL } from './labels';

/** The project's own guidelines, plus a preview of the full context the AI would get for work in this project. */
export function ProjectGuidelines({ projectId, departmentIds }: { projectId: string; departmentIds: string[] }) {
  const [items, setItems] = useState<GuidelineSummary[]>([]);
  const [ctx, setCtx] = useState<ResolvedContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.guidelines().then((all) => setItems(all.filter((g) => g.project?.id === projectId)), () => undefined);
  }, [projectId]);

  return (
    <div className="space-y-3">
      <ul className="space-y-1.5" aria-label="Project guidelines">
        {!items.length && <li className="text-xs text-muted">No project guidelines yet. Company and department guidelines still apply.</li>}
        {items.map((g) => (
          <li key={g.id} className="flex items-center justify-between gap-2 text-[13px]">
            <Link href={`/guidelines/${g.id}`} className="truncate font-medium text-accent hover:underline">{g.title}</Link>
            <span className="shrink-0 text-xs text-muted">
              {SCOPE_LABEL[g.scope]}
              {g.department && ` · ${g.department.name}`} · {g.published ? `v${g.published.version}` : 'unpublished'}
            </span>
          </li>
        ))}
      </ul>
      <Button
        variant="outline"
        size="sm"
        onClick={() => (ctx ? setCtx(null) : api.resolveGuidelines(projectId, departmentIds).then(setCtx, (e: Error) => setError(e.message)))}
      >
        {ctx ? 'Hide AI context' : 'Preview AI context'}
      </Button>
      {error && <Alert>{error}</Alert>}
      {ctx && (
        <div className="space-y-2">
          <p className="text-xs text-muted">
            Uses {ctx.versions.map((v) => `${v.title} v${v.version}`).join(', ') || 'platform rules only'} (this project&apos;s departments). {ctx.dropped.length} rule(s) dropped by precedence.
          </p>
          <pre className="max-h-80 overflow-auto rounded-lg border border-line bg-surface-2 p-3 text-xs whitespace-pre-wrap">{ctx.text}</pre>
        </div>
      )}
    </div>
  );
}
