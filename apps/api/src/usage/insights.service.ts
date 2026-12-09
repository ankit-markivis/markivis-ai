import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@companyai/database';
import type {
  AuditLogView,
  AuditQuery,
  CreateLimitInput,
  CreatePriceInput,
  ModelPriceView,
  SystemHealth,
  UsageLimitView,
  UsageQuery,
  UsageReport,
  UsageRow,
} from '@companyai/shared';
import { ModelGateway } from '../ai/model-gateway';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import { DocumentStorage } from '../documents/document-storage';
import { escapeLike, PrismaService } from '../prisma/prisma.service';
import { periodWindow, UsageService } from './usage.service';

/**
 * Group keys and labels for the usage report. Only these fixed SQL fragments are ever interpolated.
 * `label` must be functionally dependent on `key` (it is grouped too) unless it is an aggregate.
 */
const GROUPS: Record<UsageQuery['groupBy'], { key: string; label: string; join?: string; byTime?: boolean }> = {
  day: { key: `to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`, label: `to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`, byTime: true },
  week: { key: `to_char(date_trunc('week', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`, label: `'Week of ' || to_char(date_trunc('week', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`, byTime: true },
  month: { key: `to_char(date_trunc('month', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM')`, label: `to_char(date_trunc('month', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM')`, byTime: true },
  user: { key: `coalesce(e.user_id::text, 'system')`, label: `coalesce(u.name, 'Background work')`, join: 'LEFT JOIN users u ON u.id = e.user_id' },
  // A user in two departments counts in both; users in none appear under "No department".
  department: {
    key: `coalesce(d.id::text, 'none')`,
    label: `coalesce(d.name, 'No department')`,
    join: 'LEFT JOIN user_departments ud ON ud.user_id = e.user_id LEFT JOIN departments d ON d.id = ud.department_id',
  },
  project: { key: `coalesce(e.project_id::text, 'none')`, label: `coalesce(p.name, CASE WHEN e.project_id IS NULL THEN 'No project' ELSE 'Deleted project' END)`, join: 'LEFT JOIN projects p ON p.id = e.project_id' },
  agent: { key: `coalesce(e.agent_id::text, 'none')`, label: `coalesce(a.name, CASE WHEN e.agent_id IS NULL THEN 'No agent' ELSE 'Deleted agent' END)`, join: 'LEFT JOIN agents a ON a.id = e.agent_id' },
  model: { key: `e.provider || ':' || e.model_id`, label: `coalesce(max(m.label), max(e.model_id))`, join: 'LEFT JOIN ai_models m ON m.id = e.ai_model_id' },
  provider: { key: 'e.provider', label: 'e.provider' },
  kind: { key: 'e.kind::text', label: 'e.kind::text' },
};

type RawRow = Omit<UsageRow, 'estimatedCost'> & { estimatedCost: string | null };

@Injectable()
export class InsightsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly usage: UsageService,
    private readonly gateway: ModelGateway,
    private readonly storage: DocumentStorage,
  ) {}

  // ---- prices ----

  async prices(actor: AuthUser, aiModelId: string): Promise<ModelPriceView[]> {
    await this.model(actor, aiModelId);
    const rows = await this.prisma.db.modelPrice.findMany({ where: { organizationId: actor.organizationId, aiModelId }, orderBy: { effectiveFrom: 'desc' } });
    const now = Date.now();
    const activeId = rows.find((r) => r.effectiveFrom.getTime() <= now)?.id;
    return rows.map((r) => ({
      id: r.id,
      inputPerMillion: r.inputPerMillion.toString(),
      outputPerMillion: r.outputPerMillion.toString(),
      perImage: r.perImage.toString(),
      currency: r.currency,
      effectiveFrom: r.effectiveFrom.toISOString(),
      active: r.id === activeId,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async addPrice(actor: AuthUser, aiModelId: string, input: CreatePriceInput): Promise<ModelPriceView[]> {
    await this.model(actor, aiModelId);
    await this.prisma.db.$transaction(async (tx) => {
      const p = await tx.modelPrice.create({
        data: {
          organizationId: actor.organizationId,
          aiModelId,
          inputPerMillion: input.inputPerMillion,
          outputPerMillion: input.outputPerMillion,
          perImage: input.perImage,
          currency: input.currency,
          effectiveFrom: input.effectiveFrom ? new Date(input.effectiveFrom) : new Date(),
          createdById: actor.id,
        },
      });
      await this.audit.log({ action: 'model_price.created', actor, target: { type: 'model', id: aiModelId }, detail: { priceId: p.id } }, tx);
    });
    return this.prices(actor, aiModelId);
  }

  // ---- limits ----

  async limits(actor: AuthUser): Promise<UsageLimitView[]> {
    const rows = await this.prisma.db.usageLimit.findMany({ where: { organizationId: actor.organizationId }, orderBy: [{ scope: 'asc' }, { createdAt: 'asc' }] });
    const ids = rows.flatMap((r) => (r.targetId ? [r.targetId] : []));
    const [users, departments, projects] = await Promise.all([
      this.prisma.db.user.findMany({ where: { id: { in: ids }, organizationId: actor.organizationId }, select: { id: true, name: true } }),
      this.prisma.db.department.findMany({ where: { id: { in: ids }, organizationId: actor.organizationId }, select: { id: true, name: true } }),
      this.prisma.db.project.findMany({ where: { id: { in: ids }, organizationId: actor.organizationId }, select: { id: true, name: true } }),
    ]);
    const names = new Map([...users, ...departments, ...projects].map((x) => [x.id, x.name]));
    return Promise.all(
      rows.map(async (r) => {
        const { since, resets } = periodWindow(r.period);
        const perUserDefault = r.scope === 'USER' && !r.targetId;
        return {
          id: r.id,
          scope: r.scope,
          targetId: r.targetId,
          targetLabel: r.scope === 'ORGANIZATION' ? 'Whole organization' : perUserDefault ? 'Every user (default)' : (names.get(r.targetId!) ?? 'Unknown'),
          metric: r.metric,
          period: r.period,
          amount: r.amount.toString(),
          used: perUserDefault ? null : (await this.usage.used(actor, r, since)).toString(),
          resetsAt: resets.toISOString(),
        };
      }),
    );
  }

  async addLimit(actor: AuthUser, input: CreateLimitInput): Promise<UsageLimitView[]> {
    if (input.targetId) await this.target(actor, input.scope, input.targetId);
    try {
      await this.prisma.db.$transaction(async (tx) => {
        const l = await tx.usageLimit.create({ data: { organizationId: actor.organizationId, createdById: actor.id, ...input } });
        await this.audit.log({ action: 'usage_limit.created', actor, target: { type: 'usage_limit', id: l.id }, detail: { scope: l.scope, metric: l.metric, period: l.period } }, tx);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A limit for this target, metric and period already exists. Delete it first.');
      throw e;
    }
    return this.limits(actor);
  }

  async removeLimit(actor: AuthUser, id: string): Promise<void> {
    const l = await this.prisma.db.usageLimit.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!l) throw new NotFoundException('Limit not found');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.usageLimit.delete({ where: { id } });
      await this.audit.log({ action: 'usage_limit.deleted', actor, target: { type: 'usage_limit', id } }, tx);
    });
  }

  // ---- analytics ----

  async report(actor: AuthUser, q: UsageQuery): Promise<UsageReport> {
    const g = GROUPS[q.groupBy];
    const from = new Date(`${q.from}T00:00:00Z`);
    const to = new Date(Date.parse(`${q.to}T00:00:00Z`) + 86_400_000); // inclusive end date
    const measures = Prisma.sql`count(*)::int AS requests,
      (count(*) FILTER (WHERE e.status = 'FAILED'))::int AS failures,
      coalesce(sum(e.prompt_tokens), 0)::float8 AS "promptTokens",
      coalesce(sum(e.completion_tokens), 0)::float8 AS "completionTokens",
      coalesce(sum(e.images), 0)::int AS images,
      coalesce(round(avg(e.latency_ms)), 0)::int AS "avgLatencyMs",
      sum(e.estimated_cost)::text AS "estimatedCost",
      CASE WHEN count(DISTINCT e.currency) > 1 THEN 'MIXED' ELSE max(e.currency) END AS currency`;
    const where = Prisma.sql`e.organization_id = ${actor.organizationId}::uuid AND e.created_at >= ${from} AND e.created_at < ${to}`;
    const rows = await this.prisma.db.$queryRaw<RawRow[]>`
      SELECT ${Prisma.raw(g.key)} AS key, ${Prisma.raw(g.label)} AS label, ${measures}
      FROM usage_events e ${Prisma.raw(g.join ?? '')}
      WHERE ${where}
      GROUP BY ${Prisma.raw(q.groupBy === 'model' ? g.key : `${g.key}, ${g.label}`)}
      ORDER BY ${Prisma.raw(g.byTime ? 'key' : 'requests DESC, key')}
      LIMIT 500`;
    const [total] = await this.prisma.db.$queryRaw<RawRow[]>`SELECT 'total' AS key, 'Total' AS label, ${measures} FROM usage_events e WHERE ${where}`;
    return { from: q.from, to: q.to, groupBy: q.groupBy, rows, total };
  }

  // ---- audit log ----

  async auditLog(actor: AuthUser, q: AuditQuery): Promise<{ items: AuditLogView[]; nextCursor: string | null }> {
    const PAGE = 50;
    const rows = await this.prisma.db.auditLog.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(q.action ? { action: { startsWith: escapeLike(q.action) } } : {}),
        ...(q.actorId ? { actorId: q.actorId } : {}),
        createdAt: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00Z`) } : {}), ...(q.to ? { lt: new Date(Date.parse(`${q.to}T00:00:00Z`) + 86_400_000) } : {}) },
      },
      include: { actor: { select: { id: true, name: true, email: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, PAGE);
    return {
      items: page.map((r) => ({
        id: r.id,
        action: r.action,
        actor: r.actor,
        targetType: r.targetType,
        targetId: r.targetId,
        detail: r.detail,
        ip: r.ip,
        createdAt: r.createdAt.toISOString(),
      })),
      nextCursor: rows.length > PAGE ? page[page.length - 1].id : null,
    };
  }

  // ---- system health ----

  async system(actor: AuthUser): Promise<SystemHealth> {
    const t = performance.now();
    const dbOk = await this.prisma.db.$queryRaw`SELECT 1`.then(
      () => true,
      () => false,
    );
    const latencyMs = Math.round(performance.now() - t);
    const storageOk = await this.storage.check();
    const org = actor.organizationId;
    const since = new Date(Date.now() - 86_400_000);
    // Projects that approve models but none of the enabled embedding ones are never embedded on purpose: not a backlog.
    const [embeddingModels, restricted] = await Promise.all([
      this.prisma.db.aiModel.findMany({ where: { organizationId: org, enabled: true, capabilities: { has: 'EMBEDDING' } }, select: { id: true } }),
      this.prisma.db.project.findMany({ where: { organizationId: org, deletedAt: null, NOT: { allowedModelIds: { isEmpty: true } } }, select: { id: true, allowedModelIds: true } }),
    ]);
    const embeddable = new Set(embeddingModels.map((m) => m.id));
    const neverEmbedded = restricted.filter((p) => !p.allowedModelIds.some((id) => embeddable.has(id))).map((p) => p.id);
    const [requests, failures, processing, failed, chunksWithoutEmbedding] = await Promise.all([
      this.prisma.db.usageEvent.count({ where: { organizationId: org, createdAt: { gte: since } } }),
      this.prisma.db.usageEvent.count({ where: { organizationId: org, createdAt: { gte: since }, status: 'FAILED' } }),
      this.prisma.db.document.count({ where: { organizationId: org, deletedAt: null, status: 'PROCESSING' } }),
      this.prisma.db.document.count({ where: { organizationId: org, deletedAt: null, status: 'FAILED' } }),
      this.prisma.db.documentChunk.count({ where: { organizationId: org, embeddingModel: null, projectId: { notIn: neverEmbedded }, document: { deletedAt: null, status: 'READY' } } }),
    ]);
    return {
      database: { ok: dbOk, latencyMs },
      providers: this.gateway.providers(),
      storage: { ok: storageOk, backend: this.storage.backend },
      last24h: { requests, failures, failureRate: requests ? failures / requests : 0 },
      documents: { processing, failed, chunksWithoutEmbedding },
    };
  }

  // ---- internals ----

  private async model(actor: AuthUser, id: string) {
    const m = await this.prisma.db.aiModel.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!m) throw new NotFoundException('Model not found');
    return m;
  }

  /** The target must belong to the admin's organization (404 otherwise). */
  private async target(actor: AuthUser, scope: CreateLimitInput['scope'], id: string) {
    const where = { id, organizationId: actor.organizationId };
    const found =
      scope === 'USER'
        ? await this.prisma.db.user.findFirst({ where })
        : scope === 'DEPARTMENT'
          ? await this.prisma.db.department.findFirst({ where: { ...where, deletedAt: null } })
          : await this.prisma.db.project.findFirst({ where });
    if (!found) throw new NotFoundException(`${scope === 'USER' ? 'User' : scope === 'DEPARTMENT' ? 'Department' : 'Project'} not found`);
  }
}
