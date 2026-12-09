import type { GuidelineRuleView, GuidelineScope, GuidelineVersionStatus } from '@companyai/shared';
import { cn } from '@/lib/utils';

export const SCOPE_LABEL: Record<GuidelineScope, string> = {
  GLOBAL: 'Company',
  PROJECT: 'Project',
  DEPARTMENT: 'Department',
  PROJECT_DEPARTMENT: 'Project department',
};

export const VERSION_STATUS_LABEL: Record<GuidelineVersionStatus, string> = { DRAFT: 'Draft', PUBLISHED: 'Published', SUPERSEDED: 'Superseded' };

export function Strength({ strength }: { strength: GuidelineRuleView['strength'] }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide',
        strength === 'STRICT' ? 'bg-danger/10 text-danger' : 'bg-surface-2 text-muted',
      )}
    >
      {strength === 'STRICT' ? 'MUST' : 'SHOULD'}
    </span>
  );
}

/** Rules grouped by section, read-only. */
export function RuleList({ rules, label }: { rules: GuidelineRuleView[]; label: string }) {
  if (!rules.length) return <p className="text-[13px] text-muted">No rules.</p>;
  const sections = [...new Set(rules.map((r) => r.section))];
  return (
    <div className="space-y-4" aria-label={label} role="region">
      {sections.map((s) => (
        <div key={s}>
          <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">{s}</h3>
          <ul className="mt-1.5 space-y-1.5">
            {rules
              .filter((r) => r.section === s)
              .map((r, i) => (
                <li key={i} className="flex items-start gap-2 text-[13px]">
                  <Strength strength={r.strength} />
                  <span>
                    {r.statement}
                    {r.topic && (
                      <span className="ml-1.5 font-mono text-[11px] text-muted">
                        {r.topic} = {r.value}
                      </span>
                    )}
                  </span>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
