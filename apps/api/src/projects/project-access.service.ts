import { Injectable, NotFoundException } from '@nestjs/common';
import type { ProjectAccess, ProjectRole } from '@companyai/shared';
import { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';

/** The whole project permission policy. `role` is the caller's membership role, null if not a member. */
export function accessFor(canManageAllProjects: boolean, role: ProjectRole | null): ProjectAccess {
  const isAdmin = canManageAllProjects || role === 'ADMIN';
  return {
    role,
    canEdit: isAdmin,
    canManageMembers: isAdmin,
    canManageAdmins: canManageAllProjects,
    canDelete: canManageAllProjects,
  };
}

/**
 * Single source of truth for "may this user see this project". Every project-scoped feature
 * (chat, guidelines, documents, RAG) must go through here, never through a UI-supplied list.
 */
@Injectable()
export class ProjectAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** Throws 404 when the project does not exist, is deleted, is in another organization, or the caller is not a member. */
  async require(actor: AuthUser, projectId: string) {
    const project = await this.prisma.db.project.findFirst({
      where: { id: projectId, organizationId: actor.organizationId, deletedAt: null },
      include: { members: { where: { userId: actor.id }, select: { role: true } } },
    });
    const all = actor.permissions.includes('projects.manage');
    const role = project?.members[0]?.role ?? null;
    if (!project || (!all && !role)) throw new NotFoundException('Project not found');
    return { project, access: accessFor(all, role) };
  }

  /** Ids of every project the caller may read. For query filters (e.g. retrieval): `project_id = ANY(ids)`. */
  async allowedProjectIds(actor: AuthUser): Promise<string[]> {
    const rows = await this.prisma.db.project.findMany({
      where: {
        organizationId: actor.organizationId,
        deletedAt: null,
        ...(actor.permissions.includes('projects.manage') ? {} : { members: { some: { userId: actor.id } } }),
      },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }
}
