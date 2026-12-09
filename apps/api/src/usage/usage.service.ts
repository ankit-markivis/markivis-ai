import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma, type LimitMetric, type LimitPeriod, type LimitScope, type UsageKind, type UsageLimit, type UsageStatus } from '@companyai/database';
import type { AuthUser } from '../auth/auth.types';
import type { Usage } from '../ai/model-gateway';
import { PrismaService } from '../prisma/prisma.service';

export interface UsageContext {
  organizationId: string;
  userId: string | null;
  projectId?: string | null;
  agentId?: string | null;
  model: { id: string; provider: string; modelId: string };
  kind: UsageKind;
}

export interface UsageOutcome {
  status: UsageStatus;
  usage?: Usage | null;
  images?: number;
  latencyMs: number;
  error?: unknown;
}

const METRIC_LABEL: Record<LimitMetric, string> = { REQUESTS: 'request', TOKENS: 'token', IMAGES: 'image', COST: 'estimated cost' };
const SCOPE_LABEL: Record<LimitScope, string> = { ORGANIZATION: "The organization's", USER: 'Your', DEPARTMENT: "Your department's", PROJECT: "This project's" };

/** Start of the current period (UTC) and when it resets. */
export function periodWindow(period: LimitPeriod, now = new Date()): { since: Date; resets: Date } {
  if (period === 'DAY') {
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    return { since, resets: new Date(since.getTime() + 86_400_000) };
  }
  return { since: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), resets: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}

/** Short machine code for a failure: HTTP status or error class. Never the provider's message (it may echo input). */
export function errorCode(e: unknown): string {
  if (e instanceof HttpException) return String(e.getStatus());
  if (e instanceof Error) return e.name.slice(0, 40);
  return 'unknown';
}

/** Records every model call and enforces quotas before one starts. Costs are estimates from the admin's price list. */
@Injectable()
export class UsageService {
  private readonly log = new Logger('Usage');

  constructor(private readonly prisma: PrismaService) {}

  /** Never throws: losing one usage row must not fail the user's request. */
  async record(ctx: UsageContext, out: UsageOutcome): Promise<void> {
    try {
      const price = await this.prisma.db.modelPrice.findFirst({
        where: { organizationId: ctx.organizationId, aiModelId: ctx.model.id, effectiveFrom: { lte: new Date() } },
        orderBy: { effectiveFrom: 'desc' },
      });
      const prompt = out.usage?.promptTokens ?? 0;
      const completion = out.usage?.completionTokens ?? 0;
      const images = out.images ?? 0;
      const cost = price
        ? price.inputPerMillion.mul(prompt).div(1_000_000).add(price.outputPerMillion.mul(completion).div(1_000_000)).add(price.perImage.mul(images))
        : null;
      await this.prisma.db.usageEvent.create({
        data: {
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          projectId: ctx.projectId ?? null,
          agentId: ctx.agentId ?? null,
          aiModelId: ctx.model.id,
          provider: ctx.model.provider,
          modelId: ctx.model.modelId,
          kind: ctx.kind,
          status: out.status,
          promptTokens: prompt,
          completionTokens: completion,
          images,
          latencyMs: Math.max(0, Math.round(out.latencyMs)),
          estimatedCost: cost,
          currency: price?.currency ?? null,
          priceId: price?.id ?? null,
          errorCode: out.status === 'FAILED' ? errorCode(out.error) : null,
        },
      });
    } catch (e) {
      this.log.error(`could not record usage (${ctx.kind})`, e instanceof Error ? e.stack : undefined);
    }
  }

  /** Runs one non-streaming model call: quota check, timing, and a usage row whatever the outcome. */
  async track<T extends object>(ctx: UsageContext, fn: () => Promise<T>, extra?: (r: T) => { images?: number }): Promise<T> {
    const started = performance.now();
    try {
      const r = await fn();
      await this.record(ctx, { status: 'SUCCESS', usage: (r as { usage?: Usage | null }).usage, latencyMs: performance.now() - started, ...extra?.(r) });
      return r;
    } catch (e) {
      await this.record(ctx, { status: 'FAILED', latencyMs: performance.now() - started, error: e });
      throw e;
    }
  }

  /** 429 when any quota that applies to this user (and project) is used up for its period. */
  async assertWithinLimits(actor: AuthUser, kind: UsageKind, projectId?: string | null): Promise<void> {
    const limits = await this.prisma.db.usageLimit.findMany({ where: { organizationId: actor.organizationId } });
    if (!limits.length) return;
    const departments = (await this.prisma.db.userDepartment.findMany({ where: { userId: actor.id }, select: { departmentId: true } })).map((d) => d.departmentId);
    const hasOwn = (l: UsageLimit) => limits.some((o) => o.scope === 'USER' && o.targetId === actor.id && o.metric === l.metric && o.period === l.period);
    const applies = (l: UsageLimit) =>
      (l.metric !== 'IMAGES' || kind === 'IMAGE') &&
      (l.scope === 'ORGANIZATION' ||
        (l.scope === 'USER' && (l.targetId === actor.id || (l.targetId === null && !hasOwn(l)))) ||
        (l.scope === 'DEPARTMENT' && departments.includes(l.targetId!)) ||
        (l.scope === 'PROJECT' && !!projectId && l.targetId === projectId));
    for (const l of limits.filter(applies)) {
      const { since, resets } = periodWindow(l.period);
      const used = await this.used(actor, l, since);
      if (used.gte(l.amount)) {
        const fmt = (d: Prisma.Decimal) => (l.metric === 'COST' ? d.toFixed(2) : d.toFixed(0));
        throw new HttpException(
          // Figures only for the person's own limit: shared limits would reveal other people's usage.
          `${SCOPE_LABEL[l.scope]} ${l.period === 'DAY' ? 'daily' : 'monthly'} ${METRIC_LABEL[l.metric]} limit is reached${l.scope === 'USER' ? ` (${fmt(used)} of ${fmt(l.amount)})` : ''}. It resets ${resets.toISOString()}.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
  }

  /** How much of `limit` is used in the period, for the scope the limit targets. */
  async used(actor: Pick<AuthUser, 'id' | 'organizationId'>, limit: Pick<UsageLimit, 'scope' | 'targetId' | 'metric'>, since: Date): Promise<Prisma.Decimal> {
    const where: Prisma.UsageEventWhereInput = { organizationId: actor.organizationId, createdAt: { gte: since } };
    if (limit.scope === 'USER') where.userId = limit.targetId ?? actor.id;
    if (limit.scope === 'PROJECT') where.projectId = limit.targetId;
    if (limit.scope === 'DEPARTMENT') where.user = { departments: { some: { departmentId: limit.targetId! } } };
    if (limit.metric === 'REQUESTS') return new Prisma.Decimal(await this.prisma.db.usageEvent.count({ where }));
    const s = (await this.prisma.db.usageEvent.aggregate({ where, _sum: { promptTokens: true, completionTokens: true, images: true, estimatedCost: true } }))._sum;
    if (limit.metric === 'TOKENS') return new Prisma.Decimal((s.promptTokens ?? 0) + (s.completionTokens ?? 0));
    if (limit.metric === 'IMAGES') return new Prisma.Decimal(s.images ?? 0);
    return s.estimatedCost ?? new Prisma.Decimal(0);
  }
}
