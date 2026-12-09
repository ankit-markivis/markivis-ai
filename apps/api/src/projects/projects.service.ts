import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@companyai/database';
import type { CreateProjectInput, ProjectDetail, ProjectModelOption, ProjectRole, ProjectSummary, UpdateProjectInput } from '@companyai/shared';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from './project-access.service';

type Tx = Prisma.TransactionClient;
const NAME_TAKEN = 'A project with this name already exists';

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser): Promise<ProjectSummary[]> {
    const all = actor.permissions.includes('projects.manage');
    const rows = await this.prisma.db.project.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null, ...(all ? {} : { members: { some: { userId: actor.id } } }) },
      include: {
        departments: { select: { department: { select: { id: true, name: true } } } },
        members: { where: { userId: actor.id }, select: { role: true } },
        _count: { select: { members: true } },
      },
      orderBy: [{ updatedAt: 'desc' }],
    });
    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      clientName: p.clientName,
      status: p.status,
      departments: p.departments.map((d) => d.department),
      memberCount: p._count.members,
      myRole: p.members[0]?.role ?? null,
      updatedAt: p.updatedAt.toISOString(),
    }));
  }

  async modelRegistry(actor: AuthUser): Promise<ProjectModelOption[]> {
    const rows = await this.prisma.db.aiModel.findMany({
      where: { organizationId: actor.organizationId, enabled: true, capabilities: { hasSome: ['CHAT', 'IMAGE', 'VISION', 'EMBEDDING'] } },
      orderBy: { label: 'asc' },
    });
    return rows.map((m) => ({ id: m.id, label: m.label, provider: m.provider, capabilities: m.capabilities }));
  }

  async get(actor: AuthUser, id: string): Promise<ProjectDetail> {
    const { access } = await this.access.require(actor, id);
    const p = await this.prisma.db.project.findUniqueOrThrow({
      where: { id },
      include: {
        departments: { select: { department: { select: { id: true, name: true } } }, orderBy: { department: { name: 'asc' } } },
        members: {
          select: { role: true, user: { select: { id: true, name: true, email: true, status: true } } },
          orderBy: [{ role: 'asc' }, { user: { name: 'asc' } }],
        },
      },
    });
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      clientName: p.clientName,
      description: p.description,
      status: p.status,
      departments: p.departments.map((d) => d.department),
      members: p.members.map((m) => ({ userId: m.user.id, name: m.user.name, email: m.user.email, role: m.role, status: m.user.status })),
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
      access,
      allowedModelIds: p.allowedModelIds,
    };
  }

  async create(actor: AuthUser, input: CreateProjectInput): Promise<ProjectDetail> {
    const id = await this.uniqueName(() =>
      this.prisma.db.$transaction(async (tx) => {
        await assertDepartments(tx, actor.organizationId, input.departmentIds);
        const p = await tx.project.create({
          data: {
            organizationId: actor.organizationId,
            name: input.name,
            kind: input.kind,
            clientName: input.clientName,
            description: input.description,
            createdById: actor.id,
          },
        });
        await tx.projectDepartment.createMany({
          data: input.departmentIds.map((departmentId) => ({ organizationId: actor.organizationId, projectId: p.id, departmentId })),
        });
        await this.audit.log({ action: 'project.created', actor, target: { type: 'project', id: p.id }, detail: { kind: input.kind } }, tx);
        return p.id;
      }),
    );
    return this.get(actor, id);
  }

  async update(actor: AuthUser, id: string, input: UpdateProjectInput): Promise<ProjectDetail> {
    const { project, access } = await this.access.require(actor, id);
    if (!access.canEdit) throw new ForbiddenException('Only project admins can edit this project');
    const kind = input.kind ?? project.kind;
    const clientName = input.clientName !== undefined ? input.clientName : project.clientName;
    if (kind === 'CLIENT' && !clientName) throw new BadRequestException('Client projects need a client name');
    // Which models may see this project's data is a security setting: organization-wide project managers only, never a project admin.
    if (input.allowedModelIds) {
      if (!access.canManageAdmins) throw new ForbiddenException('Only project managers can change which models this project may use');
      const ids = [...new Set(input.allowedModelIds)];
      const found = await this.prisma.db.aiModel.count({ where: { id: { in: ids }, organizationId: actor.organizationId } });
      if (found !== ids.length) throw new BadRequestException('Choose models from the registered list');
      input = { ...input, allowedModelIds: ids };
    }

    await this.uniqueName(() =>
      this.prisma.db.$transaction(async (tx) => {
        const { departmentIds, ...fields } = input;
        if (departmentIds) {
          await assertDepartments(tx, actor.organizationId, departmentIds);
          await tx.projectDepartment.deleteMany({ where: { projectId: id } });
          await tx.projectDepartment.createMany({
            data: departmentIds.map((departmentId) => ({ organizationId: actor.organizationId, projectId: id, departmentId })),
          });
        }
        // Always touch updated_at, so department-only changes also move the project up the list.
        await tx.project.update({ where: { id }, data: { ...fields, updatedAt: new Date() } });
        await this.audit.log({ action: 'project.updated', actor, target: { type: 'project', id }, detail: { fields: Object.keys(input) } }, tx);
      }),
    );
    return this.get(actor, id);
  }

  async remove(actor: AuthUser, id: string): Promise<void> {
    const { access } = await this.access.require(actor, id);
    if (!access.canDelete) throw new ForbiddenException('Only Super Admins can delete projects');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.project.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.log({ action: 'project.deleted', actor, target: { type: 'project', id } }, tx);
    });
  }

  /** Adds a user to the project or changes their role. */
  async setMember(actor: AuthUser, projectId: string, userId: string, role: ProjectRole): Promise<ProjectDetail> {
    const { access } = await this.access.require(actor, projectId);
    await this.prisma.db.$transaction(async (tx) => {
      const current = await tx.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } } });
      assertCanChange(access, role === 'ADMIN' || current?.role === 'ADMIN');
      const user = await tx.user.findFirst({
        where: { id: userId, organizationId: actor.organizationId, deletedAt: null },
        select: { status: true, roles: { select: { role: { select: { key: true } } } } },
      });
      if (!user) throw new NotFoundException('User not found');
      if (user.status !== 'ACTIVE') throw new BadRequestException('Disabled users cannot be added to projects');
      if (role === 'ADMIN' && !user.roles.some((r) => r.role.key === 'PROJECT_ADMIN' || r.role.key === 'SUPER_ADMIN')) {
        throw new BadRequestException('Only users with the Project Admin or Super Admin role can be project admins');
      }
      await tx.projectMember.upsert({
        where: { projectId_userId: { projectId, userId } },
        update: { role },
        create: { organizationId: actor.organizationId, projectId, userId, role, addedById: actor.id },
      });
      await this.audit.log(
        { action: current ? 'project.member_role_changed' : 'project.member_added', actor, target: { type: 'project', id: projectId }, detail: { userId, role } },
        tx,
      );
    });
    return this.get(actor, projectId);
  }

  async removeMember(actor: AuthUser, projectId: string, userId: string): Promise<void> {
    const { access } = await this.access.require(actor, projectId);
    await this.prisma.db.$transaction(async (tx) => {
      const current = await tx.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } } });
      if (!current) throw new NotFoundException('Not a member of this project');
      assertCanChange(access, current.role === 'ADMIN');
      await tx.projectMember.delete({ where: { projectId_userId: { projectId, userId } } });
      await this.audit.log({ action: 'project.member_removed', actor, target: { type: 'project', id: projectId }, detail: { userId } }, tx);
    });
  }

  /** Maps the case-insensitive unique name index violation to 409. */
  private async uniqueName<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(NAME_TAKEN);
      throw e;
    }
  }
}

function assertCanChange(access: { canManageMembers: boolean; canManageAdmins: boolean }, touchesAdmin: boolean) {
  if (touchesAdmin ? !access.canManageAdmins : !access.canManageMembers) {
    throw new ForbiddenException(touchesAdmin ? 'Only Super Admins can add, change or remove project admins' : 'Only project admins can manage members');
  }
}

async function assertDepartments(tx: Tx, organizationId: string, ids: string[]) {
  if (!ids.length) return;
  const n = await tx.department.count({ where: { id: { in: ids }, organizationId, deletedAt: null } });
  if (n !== new Set(ids).size) throw new BadRequestException('Unknown department');
}
