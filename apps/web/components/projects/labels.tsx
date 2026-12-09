import type { ProjectKind, ProjectRole, ProjectStatus } from '@companyai/shared';
import { cn } from '@/lib/utils';

export const STATUS_LABEL: Record<ProjectStatus, string> = { ACTIVE: 'Active', ON_HOLD: 'On hold', COMPLETED: 'Completed', ARCHIVED: 'Archived' };
export const KIND_LABEL: Record<ProjectKind, string> = { CLIENT: 'Client', INTERNAL: 'Internal' };
export const ROLE_LABEL: Record<string, string> = { SUPER_ADMIN: "Super Admin", PROJECT_ADMIN: "Project Admin", TEAM_MEMBER: "Team Member" };
export const PROJECT_ROLE_LABEL: Record<ProjectRole, string> = { ADMIN: 'Project admin', MEMBER: 'Member' };

const DOT: Record<ProjectStatus, string> = { ACTIVE: 'bg-emerald-500', ON_HOLD: 'bg-amber-500', COMPLETED: 'bg-sky-500', ARCHIVED: 'bg-muted' };

export function StatusBadge({ status }: { status: ProjectStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted">
      <span aria-hidden className={cn('size-1.5 rounded-full', DOT[status])} />
      {STATUS_LABEL[status]}
    </span>
  );
}

export function Tag({ children }: { children: React.ReactNode }) {
  return <span className="inline-flex items-center rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-muted">{children}</span>;
}
