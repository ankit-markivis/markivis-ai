import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@companyai/database';
import {
  AGENT_TOOLS,
  type AgentDetail,
  type AgentSummary,
  type AgentToolKey,
  type AgentVersionView,
  type CreateAgentInput,
  type ShareAgentInput,
  type UpdateAgentInput,
} from '@companyai/shared';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { agentAccess, agentLevel, type Viewer } from './agent-access';

const include = {
  owner: { select: { id: true, name: true } },
  project: { select: { id: true, name: true, deletedAt: true } },
  model: { select: { id: true, label: true } },
  shares: {
    include: {
      user: { select: { id: true, name: true } },
      project: { select: { id: true, name: true } },
      department: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.AgentInclude;
type AgentRow = Prisma.AgentGetPayload<{ include: typeof include }>;

type Snapshot = AgentVersionView['snapshot'];
const snapshotOf = (a: Pick<AgentRow, 'name' | 'description' | 'instructions' | 'conversationStarters' | 'projectId' | 'tools' | 'modelId'>): Snapshot => ({
  name: a.name,
  description: a.description,
  instructions: a.instructions,
  conversationStarters: a.conversationStarters,
  projectId: a.projectId,
  tools: a.tools as AgentToolKey[],
  modelId: a.modelId,
});

@Injectable()
export class AgentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectAccessService,
    private readonly audit: AuditService,
  ) {}

  /** The viewer's live memberships: shares through projects/departments count only while these hold. */
  private async viewer(actor: AuthUser): Promise<Viewer> {
    const [projectIds, depts] = await Promise.all([
      this.projects.allowedProjectIds(actor),
      this.prisma.db.userDepartment.findMany({ where: { userId: actor.id, department: { deletedAt: null } }, select: { departmentId: true } }),
    ]);
    return {
      userId: actor.id,
      projectIds: new Set(projectIds),
      departmentIds: new Set(depts.map((d) => d.departmentId)),
      canModerate: actor.permissions.includes('agents.manage'),
    };
  }

  async list(actor: AuthUser): Promise<AgentSummary[]> {
    const v = await this.viewer(actor);
    const rows = await this.prisma.db.agent.findMany({
      where: {
        organizationId: actor.organizationId,
        deletedAt: null,
        ...(v.canModerate
          ? {}
          : {
              OR: [
                { ownerId: actor.id },
                { shares: { some: { userId: actor.id } } },
                { shares: { some: { projectId: { in: [...v.projectIds] } } } },
                { shares: { some: { departmentId: { in: [...v.departmentIds] } } } },
              ],
            }),
      },
      include,
      orderBy: { updatedAt: 'desc' },
    });
    return rows.flatMap((a) => {
      const level = agentLevel(a.ownerId, a.shares, v);
      return level ? [this.summary(a, level, v)] : [];
    });
  }

  async get(actor: AuthUser, id: string): Promise<AgentDetail> {
    const { agent, level, v } = await this.load(actor, id);
    return this.detail(agent, level, v);
  }

  async create(actor: AuthUser, input: CreateAgentInput): Promise<AgentDetail> {
    if (input.projectId) await this.projects.require(actor, input.projectId);
    await this.assertModel(actor, input.modelId);
    const id = await this.prisma.db.$transaction(async (tx) => {
      const a = await tx.agent.create({ data: { organizationId: actor.organizationId, ownerId: actor.id, ...input } });
      await tx.agentVersion.create({ data: { agentId: a.id, version: 1, snapshot: snapshotOf(a), editedById: actor.id } });
      await this.audit.log({ action: 'agent.created', actor, target: { type: 'agent', id: a.id }, detail: { tools: input.tools, projectId: input.projectId } }, tx);
      return a.id;
    });
    return this.get(actor, id);
  }

  async update(actor: AuthUser, id: string, input: UpdateAgentInput, action = 'agent.updated'): Promise<AgentDetail> {
    const { agent, level } = await this.load(actor, id);
    if (!agentAccess(level).canEdit) throw new ForbiddenException('You can use this agent but not edit it');
    const next = { ...snapshotOf(agent), ...input };
    if (next.tools.some((t) => AGENT_TOOLS[t].needsProject) && !next.projectId) throw new BadRequestException('Project tools need a linked project');
    // Linking a (different) project requires that the editor can access it.
    if (next.projectId && next.projectId !== agent.projectId) await this.projects.require(actor, next.projectId);
    if (next.modelId !== agent.modelId) await this.assertModel(actor, next.modelId);

    try {
      await this.prisma.db.$transaction(async (tx) => {
        const version = agent.currentVersion + 1;
        // Version row first: a concurrent edit from the same base hits the (agent_id, version) primary key.
        await tx.agentVersion.create({ data: { agentId: id, version, snapshot: next, editedById: actor.id } });
        await tx.agent.update({ where: { id }, data: { ...next, currentVersion: version } });
        await this.audit.log({ action, actor, target: { type: 'agent', id }, detail: { version, fields: Object.keys(input) } }, tx);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Someone else changed this agent at the same time. Reload and try again.');
      }
      throw e;
    }
    return this.get(actor, id);
  }

  async versions(actor: AuthUser, id: string): Promise<AgentVersionView[]> {
    const { level } = await this.load(actor, id);
    if (!agentAccess(level).canEdit) throw new ForbiddenException('Only owners and editors can see the history');
    const rows = await this.prisma.db.agentVersion.findMany({
      where: { agentId: id },
      include: { editedBy: { select: { name: true } } },
      orderBy: { version: 'desc' },
    });
    return rows.map((r) => ({ version: r.version, editedBy: r.editedBy.name, createdAt: r.createdAt.toISOString(), snapshot: r.snapshot as Snapshot }));
  }

  /** Restores an old version by saving it as a new version; history is never rewritten. */
  async restore(actor: AuthUser, id: string, version: number): Promise<AgentDetail> {
    await this.load(actor, id); // 404 before revealing whether a version exists
    const row = await this.prisma.db.agentVersion.findUnique({ where: { agentId_version: { agentId: id, version } } });
    if (!row) throw new NotFoundException('Version not found');
    return this.update(actor, id, row.snapshot as Snapshot, 'agent.version_restored');
  }

  async remove(actor: AuthUser, id: string): Promise<void> {
    const { level, v } = await this.load(actor, id);
    if (!agentAccess(level, v.canModerate).canDelete) throw new ForbiddenException('Only the owner can delete this agent');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.agent.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.log({ action: 'agent.deleted', actor, target: { type: 'agent', id }, detail: { moderated: level !== 'OWNER' } }, tx);
    });
  }

  async share(actor: AuthUser, id: string, input: ShareAgentInput): Promise<AgentDetail> {
    const { agent, level } = await this.load(actor, id);
    if (!agentAccess(level).canShare) throw new ForbiddenException('Only the owner can change sharing');
    const org = actor.organizationId;
    const { targetType, targetId, permission } = input;

    if (targetType === 'USER') {
      if (targetId === agent.ownerId) throw new BadRequestException('The owner already has access');
      const user = await this.prisma.db.user.findFirst({ where: { id: targetId, organizationId: org, deletedAt: null }, select: { status: true } });
      if (!user) throw new NotFoundException('User not found');
      if (user.status !== 'ACTIVE') throw new BadRequestException('Cannot share with a disabled user');
    } else if (targetType === 'PROJECT') {
      await this.projects.require(actor, targetId); // you can only share with projects you can see
    } else if (!(await this.prisma.db.department.findFirst({ where: { id: targetId, organizationId: org, deletedAt: null } }))) {
      throw new NotFoundException('Department not found');
    }

    const key = targetType === 'USER' ? 'userId' : targetType === 'PROJECT' ? 'projectId' : 'departmentId';
    const where = { [`agentId_${key}`]: { agentId: id, [key]: targetId } } as unknown as Prisma.AgentShareWhereUniqueInput;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.agentShare.upsert({
        where,
        update: { permission },
        create: { organizationId: org, agentId: id, targetType, [key]: targetId, permission, createdById: actor.id },
      });
      await this.audit.log({ action: 'agent.shared', actor, target: { type: 'agent', id }, detail: { targetType, targetId, permission } }, tx);
    });
    return this.get(actor, id);
  }

  async unshare(actor: AuthUser, id: string, shareId: string): Promise<AgentDetail> {
    const { level } = await this.load(actor, id);
    if (!agentAccess(level).canShare) throw new ForbiddenException('Only the owner can change sharing');
    await this.prisma.db.$transaction(async (tx) => {
      const { count } = await tx.agentShare.deleteMany({ where: { id: shareId, agentId: id } });
      if (!count) throw new NotFoundException('Share not found');
      await this.audit.log({ action: 'agent.unshared', actor, target: { type: 'agent', id }, detail: { shareId } }, tx);
    });
    return this.get(actor, id);
  }

  /** For running an agent in chat: 404 unless the caller can (still) use it. Checked on every message. */
  async runnable(actor: AuthUser, id: string) {
    return (await this.load(actor, id)).agent;
  }

  /** A chosen model must be an enabled chat model of the same organization. */
  private async assertModel(actor: AuthUser, modelId: string | null | undefined) {
    if (!modelId) return;
    const ok = await this.prisma.db.aiModel.findFirst({ where: { id: modelId, organizationId: actor.organizationId, enabled: true, capabilities: { has: 'CHAT' } } });
    if (!ok) throw new BadRequestException('Choose an enabled chat model');
  }

  /** 404 unless the agent exists in the caller's organization and the caller has some access to it. */
  private async load(actor: AuthUser, id: string) {
    const agent = await this.prisma.db.agent.findFirst({ where: { id, organizationId: actor.organizationId, deletedAt: null }, include });
    const v = await this.viewer(actor);
    const level = agent && agentLevel(agent.ownerId, agent.shares, v);
    if (!agent || !level) throw new NotFoundException('Agent not found');
    return { agent, level, v };
  }

  private summary(a: AgentRow, level: NonNullable<ReturnType<typeof agentLevel>>, v: Viewer): AgentSummary {
    const projectVisible = !!a.project && !a.project.deletedAt && v.projectIds.has(a.project.id);
    return {
      id: a.id,
      name: a.name,
      description: a.description,
      owner: a.owner,
      project: a.project ? { id: a.project.id, name: projectVisible ? a.project.name : null } : null,
      tools: a.tools as AgentToolKey[],
      shareCount: a.shares.length,
      access: agentAccess(level, v.canModerate),
      updatedAt: a.updatedAt.toISOString(),
    };
  }

  private detail(a: AgentRow, level: NonNullable<ReturnType<typeof agentLevel>>, v: Viewer): AgentDetail {
    return {
      ...this.summary(a, level, v),
      instructions: a.instructions,
      conversationStarters: a.conversationStarters,
      currentVersion: a.currentVersion,
      model: a.model,
      shares:
        level === 'OWNER' || v.canModerate
          ? a.shares.map((s) => ({
              id: s.id,
              targetType: s.targetType,
              target: (s.user ?? s.project ?? s.department)!,
              permission: s.permission,
            }))
          : null,
    };
  }
}
