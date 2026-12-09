import type { AgentAccess, AgentAccessLevel } from '@companyai/shared';

export interface ShareLink {
  targetType: 'USER' | 'PROJECT' | 'DEPARTMENT';
  userId: string | null;
  projectId: string | null;
  departmentId: string | null;
  permission: 'USE' | 'EDIT';
}

export interface Viewer {
  userId: string;
  projectIds: ReadonlySet<string>; // projects the viewer may access right now
  departmentIds: ReadonlySet<string>; // departments the viewer belongs to right now
  canModerate: boolean; // agents.manage
}

/** Highest access the viewer has, or null (= the agent is invisible to them, 404). Evaluated live, so leaving a project or department revokes access. */
export function agentLevel(ownerId: string, shares: readonly ShareLink[], v: Viewer): AgentAccessLevel | null {
  if (ownerId === v.userId) return 'OWNER';
  const direct = shares.find((s) => s.targetType === 'USER' && s.userId === v.userId);
  if (direct?.permission === 'EDIT') return 'EDIT';
  if (
    direct ||
    shares.some((s) => (s.projectId && v.projectIds.has(s.projectId)) || (s.departmentId && v.departmentIds.has(s.departmentId)))
  ) {
    return 'USE';
  }
  return v.canModerate ? 'MODERATE' : null;
}

/** `canModerate` is separate from the level: a moderator who also received a share keeps the delete right. */
export function agentAccess(level: AgentAccessLevel, canModerate = false): AgentAccess {
  return {
    level,
    canEdit: level === 'OWNER' || level === 'EDIT',
    canShare: level === 'OWNER',
    canDelete: level === 'OWNER' || level === 'MODERATE' || canModerate,
  };
}
