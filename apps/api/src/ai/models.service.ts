import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@companyai/database';
import { PROVIDER_CAPABILITIES, type AiModelView, type ChatModelOption, type CreateModelInput, type ModelProvider, type RoleKey, type RouteReason, type UpdateModelInput } from '@companyai/shared';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { UsageService } from '../usage/usage.service';
import { ModelGateway } from './model-gateway';
import { pickByTier } from './routing';

type Row = Prisma.AiModelGetPayload<object>;
const view = (m: Row): AiModelView => ({
  id: m.id,
  provider: m.provider,
  modelId: m.modelId,
  label: m.label,
  capabilities: m.capabilities,
  enabled: m.enabled,
  isAdminAi: m.isAdminAi,
  isChatDefault: m.isChatDefault,
  allowedRoles: m.allowedRoles as RoleKey[],
  tier: m.tier,
  createdAt: m.createdAt.toISOString(),
});

type ModelUser = Pick<AuthUser, 'organizationId' | 'roles'>;

/** Models restricted to some roles are invisible and unusable for everyone else. */
export const roleFilter = (actor: Pick<AuthUser, 'roles'>): Prisma.AiModelWhereInput => ({ OR: [{ allowedRoles: { isEmpty: true } }, { allowedRoles: { hasSome: actor.roles } }] });

/**
 * A project's approved models as a query filter (empty list or no project = no restriction). Combine with roleFilter: both must allow.
 * Enforced here, in the API, for every model call made on behalf of a project.
 */
export async function approvedModels(prisma: PrismaService, organizationId: string, projectId: string | null | undefined): Promise<Prisma.AiModelWhereInput> {
  if (!projectId) return {};
  const p = await prisma.db.project.findFirst({ where: { id: projectId, organizationId, deletedAt: null }, select: { allowedModelIds: true } });
  // An AND clause, not a top-level `id`: callers spread this next to their own `id` (an explicitly requested model), which must not replace it.
  return p?.allowedModelIds.length ? { AND: [{ id: { in: p.allowedModelIds } }] } : {};
}

@Injectable()
export class ModelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly gateway: ModelGateway,
    private readonly usage: UsageService,
  ) {}

  providers() {
    return this.gateway.providers();
  }

  async list(actor: AuthUser): Promise<AiModelView[]> {
    const rows = await this.prisma.db.aiModel.findMany({ where: { organizationId: actor.organizationId }, orderBy: { createdAt: 'asc' } });
    return rows.map(view);
  }

  async create(actor: AuthUser, input: CreateModelInput): Promise<AiModelView> {
    try {
      return view(
        await this.prisma.db.$transaction(async (tx) => {
          const m = await tx.aiModel.create({ data: { organizationId: actor.organizationId, createdById: actor.id, ...input } });
          await this.audit.log({ action: 'model.created', actor, target: { type: 'model', id: m.id }, detail: { modelId: m.modelId } }, tx);
          return m;
        }),
      );
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('This model is already registered');
      throw e;
    }
  }

  async update(actor: AuthUser, id: string, input: UpdateModelInput): Promise<AiModelView> {
    const current = await this.find(actor, id);
    const next = { ...current, ...input };
    if (next.isAdminAi && (!next.enabled || !next.capabilities.includes('TOOLS'))) {
      throw new BadRequestException('The Admin AI model must be enabled and support tool calling');
    }
    if (next.isChatDefault && (!next.enabled || !next.capabilities.includes('CHAT'))) {
      throw new BadRequestException('The default chat model must be enabled and support chat');
    }
    const unsupported = next.capabilities.filter((c) => !PROVIDER_CAPABILITIES[next.provider as ModelProvider]?.includes(c));
    if (unsupported.length) throw new BadRequestException(`This provider does not support: ${unsupported.join(', ')}`);
    return view(
      await this.prisma.db.$transaction(async (tx) => {
        // Only one Admin AI model per organization (also a partial unique index).
        if (input.isAdminAi) await tx.aiModel.updateMany({ where: { organizationId: actor.organizationId, isAdminAi: true, NOT: { id } }, data: { isAdminAi: false } });
        if (input.isChatDefault) await tx.aiModel.updateMany({ where: { organizationId: actor.organizationId, isChatDefault: true, NOT: { id } }, data: { isChatDefault: false } });
        const m = await tx.aiModel.update({ where: { id }, data: input });
        await this.audit.log({ action: 'model.updated', actor, target: { type: 'model', id }, detail: { fields: Object.keys(input) } }, tx);
        return m;
      }),
    );
  }

  async remove(actor: AuthUser, id: string): Promise<void> {
    await this.find(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.aiModel.delete({ where: { id } });
      await this.audit.log({ action: 'model.deleted', actor, target: { type: 'model', id } }, tx);
    });
  }

  /** Sends one tiny request through the gateway so the admin can see the model id and token work. */
  async test(actor: AuthUser, id: string): Promise<{ ok: true; reply: string }> {
    const m = await this.find(actor, id);
    if (!m.capabilities.includes('CHAT') && m.capabilities.includes('EMBEDDING')) {
      const ctx = { organizationId: actor.organizationId, userId: actor.id, model: m, kind: 'MODEL_TEST' as const };
      const [v] = (await this.usage.track(ctx, async () => ({ vectors: await this.gateway.embed(m, ['test']) }))).vectors;
      return { ok: true, reply: `embedding with ${v.length} dimensions` };
    }
    const r = await this.usage.track({ organizationId: actor.organizationId, userId: actor.id, model: m, kind: 'MODEL_TEST' }, () =>
      this.gateway.chat({ provider: m.provider, model: m.modelId, messages: [{ role: 'user', content: 'Reply with the single word OK.' }] }),
    );
    return { ok: true, reply: (r.content ?? '').slice(0, 100) };
  }

  /** The model the Admin AI uses, or null when none is set up. */
  adminModel(organizationId: string) {
    return this.prisma.db.aiModel.findFirst({ where: { organizationId, isAdminAi: true, enabled: true } });
  }

  /** Models the caller may pick for a chat (in a project: only the project's approved ones). */
  async chatOptions(actor: ModelUser, projectId?: string | null): Promise<ChatModelOption[]> {
    const rows = await this.prisma.db.aiModel.findMany({
      where: { organizationId: actor.organizationId, enabled: true, capabilities: { has: 'CHAT' }, ...roleFilter(actor), ...(await approvedModels(this.prisma, actor.organizationId, projectId)) },
      orderBy: [{ isChatDefault: 'desc' }, { label: 'asc' }],
    });
    return rows.map((m) => ({ id: m.id, label: m.label, isDefault: m.isChatDefault }));
  }

  private async usableChat(actor: ModelUser, projectId: string | null | undefined) {
    return { organizationId: actor.organizationId, enabled: true, capabilities: { has: 'CHAT' as const }, ...roleFilter(actor), ...(await approvedModels(this.prisma, actor.organizationId, projectId)) };
  }

  /** The model to use: the first preferred one the caller may use here, else the default, else null. Honours the project's approved list. */
  async chatModel(actor: ModelUser, projectId: string | null | undefined, ...preferred: (string | null | undefined)[]) {
    const usable = await this.usableChat(actor, projectId);
    for (const id of preferred) {
      if (!id) continue;
      const m = await this.prisma.db.aiModel.findFirst({ where: { id, ...usable } });
      if (m) return m;
    }
    return this.prisma.db.aiModel.findFirst({ where: usable, orderBy: [{ isChatDefault: 'desc' }, { createdAt: 'asc' }] });
  }

  /**
   * Chooses the model for one message. A model the user picked (or the agent's) wins whenever it is allowed here;
   * otherwise rules pick by tier from the usable models (see routing.ts). No model reads the message to decide.
   */
  async routeChat(
    actor: ModelUser,
    projectId: string | null | undefined,
    o: { chosen?: string | null; agent?: string | null; chars: number; sources: number },
  ) {
    const usable = await this.usableChat(actor, projectId);
    for (const [id, reason] of [[o.chosen, 'chosen'], [o.agent, 'agent']] as const) {
      if (!id) continue;
      const model = await this.prisma.db.aiModel.findFirst({ where: { id, ...usable } });
      if (model) return { model, reason: reason as RouteReason };
    }
    const rows = await this.prisma.db.aiModel.findMany({ where: usable, orderBy: [{ isChatDefault: 'desc' }, { createdAt: 'asc' }] });
    return pickByTier(rows, o);
  }

  /** The error for "no model can answer": names the project approval when that is the reason. */
  async noModelError(organizationId: string, projectId: string | null | undefined) {
    const restricted = Object.keys(await approvedModels(this.prisma, organizationId, projectId)).length > 0;
    return new ConflictException(
      restricted ? 'None of the models approved for this project are available to you. Ask a project manager to approve a model.' : 'No chat model is set up yet. A Super Admin can add one under Models.',
    );
  }

  private async find(actor: AuthUser, id: string) {
    const m = await this.prisma.db.aiModel.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!m) throw new NotFoundException('Model not found');
    return m;
  }
}
