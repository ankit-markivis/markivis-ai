import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@companyai/database';
import type {
  ConflictReport,
  CreateGuidelineInput,
  GuidelineAccess,
  GuidelineDetail,
  GuidelineDiff,
  GuidelineRuleView,
  GuidelineSummary,
  GuidelineVersionDetail,
  ResolvedContext,
  SaveDraftInput,
} from '@companyai/shared';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { checkConflicts, diff, resolve, type Layer, type SourcedRule } from './guideline-engine';

export type PinnableLayer = Layer & { versionId: string };

type Tx = Prisma.TransactionClient;
const ruleSelect = { section: true, topic: true, value: true, strength: true, statement: true } satisfies Prisma.GuidelineRuleSelect;
const include = {
  project: { select: { id: true, name: true } },
  department: { select: { id: true, name: true } },
  versions: { where: { status: { in: ['PUBLISHED', 'DRAFT'] } }, select: { version: true, status: true, publishedAt: true } },
} satisfies Prisma.GuidelineInclude;
type Row = Prisma.GuidelineGetPayload<{ include: typeof include }>;

/**
 * Who may do what. Company and department guidelines: everyone reads, `guidelines.publish` edits and publishes.
 * Project guidelines: readable by whoever can access the project; project ADMINs with `guidelines.propose` may edit drafts.
 */
export function guidelineAccess(actor: Pick<AuthUser, 'permissions'>, projectRole: 'ADMIN' | 'MEMBER' | null, projectScoped: boolean): GuidelineAccess {
  const publisher = actor.permissions.includes('guidelines.publish');
  return {
    canEdit: publisher || (projectScoped && projectRole === 'ADMIN' && actor.permissions.includes('guidelines.propose')),
    canPublish: publisher,
  };
}

@Injectable()
export class GuidelinesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectAccessService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser): Promise<GuidelineSummary[]> {
    const [allowed, adminOf] = await Promise.all([
      this.projects.allowedProjectIds(actor),
      this.prisma.db.projectMember.findMany({ where: { userId: actor.id, role: 'ADMIN' }, select: { projectId: true } }),
    ]);
    const admin = new Set(adminOf.map((m) => m.projectId));
    const rows = await this.prisma.db.guideline.findMany({
      where: {
        organizationId: actor.organizationId,
        AND: [{ OR: [{ projectId: null }, { projectId: { in: allowed } }] }, { OR: [{ departmentId: null }, { department: { deletedAt: null } }] }],
      },
      include,
    });
    return rows
      .map((g) => this.summary(g, guidelineAccess(actor, g.projectId && admin.has(g.projectId) ? 'ADMIN' : null, !!g.projectId)))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  async get(actor: AuthUser, id: string): Promise<GuidelineDetail> {
    const { g, access } = await this.load(actor, id);
    const versions = await this.prisma.db.guidelineVersion.findMany({
      where: { guidelineId: id, ...(access.canEdit ? {} : { status: { not: 'DRAFT' } }) },
      include: { createdBy: { select: { name: true } }, publishedBy: { select: { name: true } }, _count: { select: { rules: true } } },
      orderBy: { version: 'desc' },
    });
    return {
      ...this.summary(g, access),
      versions: versions.map((v) => ({
        version: v.version,
        status: v.status,
        note: v.note,
        createdBy: v.createdBy.name,
        createdAt: v.createdAt.toISOString(),
        publishedBy: v.publishedBy?.name ?? null,
        publishedAt: v.publishedAt?.toISOString() ?? null,
        ruleCount: v._count.rules,
      })),
    };
  }

  async create(actor: AuthUser, input: CreateGuidelineInput): Promise<GuidelineDetail> {
    const org = actor.organizationId;
    let role: 'ADMIN' | 'MEMBER' | null = null;
    if (input.projectId) {
      const { project, access } = await this.projects.require(actor, input.projectId);
      role = access.role;
      if (input.departmentId && !(await this.prisma.db.projectDepartment.findFirst({ where: { projectId: project.id, departmentId: input.departmentId } }))) {
        throw new BadRequestException('That department is not assigned to this project');
      }
    }
    if (input.departmentId && !(await this.prisma.db.department.findFirst({ where: { id: input.departmentId, organizationId: org, deletedAt: null } }))) {
      throw new NotFoundException('Department not found');
    }
    if (!guidelineAccess(actor, role, !!input.projectId).canEdit) throw new ForbiddenException('You cannot create guidelines here');
    try {
      const id = await this.prisma.db.$transaction(async (tx) => {
        const g = await tx.guideline.create({ data: { ...input, organizationId: org, createdById: actor.id } });
        await this.audit.log({ action: 'guideline.created', actor, target: { type: 'guideline', id: g.id }, detail: { scope: g.scope, projectId: g.projectId, departmentId: g.departmentId } }, tx);
        return g.id;
      });
      return this.get(actor, id);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Guidelines for this scope already exist');
      throw e;
    }
  }

  async version(actor: AuthUser, id: string, version: number): Promise<GuidelineVersionDetail> {
    const { access } = await this.load(actor, id);
    const v = await this.prisma.db.guidelineVersion.findUnique({
      where: { guidelineId_version: { guidelineId: id, version } },
      include: { createdBy: { select: { name: true } }, publishedBy: { select: { name: true } }, rules: { select: ruleSelect, orderBy: { position: 'asc' } } },
    });
    if (!v || (v.status === 'DRAFT' && !access.canEdit)) throw new NotFoundException('Version not found');
    return {
      version: v.version,
      status: v.status,
      note: v.note,
      createdBy: v.createdBy.name,
      createdAt: v.createdAt.toISOString(),
      publishedBy: v.publishedBy?.name ?? null,
      publishedAt: v.publishedAt?.toISOString() ?? null,
      ruleCount: v.rules.length,
      rules: v.rules,
    };
  }

  /** Creates the draft (next version number) or replaces its content. Published versions are never touched. */
  async saveDraft(actor: AuthUser, id: string, input: SaveDraftInput): Promise<GuidelineDetail> {
    await this.requireEdit(actor, id);
    try {
      await this.prisma.db.$transaction(async (tx) => {
        let draft = await tx.guidelineVersion.findFirst({ where: { guidelineId: id, status: 'DRAFT' } });
        if (draft) {
          draft = await tx.guidelineVersion.update({ where: { id: draft.id }, data: { note: input.note } });
          await tx.guidelineRule.deleteMany({ where: { versionId: draft.id } });
        } else {
          const last = await tx.guidelineVersion.aggregate({ where: { guidelineId: id }, _max: { version: true } });
          draft = await tx.guidelineVersion.create({ data: { guidelineId: id, version: (last._max.version ?? 0) + 1, note: input.note, createdById: actor.id } });
        }
        await tx.guidelineRule.createMany({ data: input.rules.map((r, position) => ({ ...r, versionId: draft.id, position })) });
        await tx.guideline.update({ where: { id }, data: { updatedAt: new Date() } });
        await this.audit.log({ action: 'guideline.draft_saved', actor, target: { type: 'guideline', id }, detail: { version: draft.version, rules: input.rules.length } }, tx);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Someone else started a draft at the same time. Reload and try again.');
      throw e;
    }
    return this.get(actor, id);
  }

  async discardDraft(actor: AuthUser, id: string): Promise<void> {
    await this.requireEdit(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      const draft = await tx.guidelineVersion.findFirst({ where: { guidelineId: id, status: 'DRAFT' } });
      if (!draft) throw new NotFoundException('There is no draft');
      await tx.guidelineVersion.delete({ where: { id: draft.id } });
      await this.audit.log({ action: 'guideline.draft_discarded', actor, target: { type: 'guideline', id }, detail: { version: draft.version } }, tx);
    });
  }

  async check(actor: AuthUser, id: string): Promise<ConflictReport> {
    const { g } = await this.requireEdit(actor, id);
    return this.prisma.db.$transaction((tx) => this.conflicts(tx, g));
  }

  /** Publishes the draft: conflict check, supersede the old version, publish the new one, audit. All in one transaction. */
  async publish(actor: AuthUser, id: string): Promise<GuidelineDetail> {
    const { g, access } = await this.load(actor, id);
    if (!access.canPublish) throw new ForbiddenException('Only Super Admins can publish guidelines');
    await this.prisma.db.$transaction(async (tx) => {
      // One publish at a time per organization, so two drafts cannot pass the conflict check against each other's old state.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`guidelines:${actor.organizationId}`}))`;
      const report = await this.conflicts(tx, g);
      if (report.blocking) throw new ConflictException({ message: `Publishing is blocked: ${report.blocking} MUST rule conflict(s). Resolve them first.`, report });
      const draft = (await tx.guidelineVersion.findFirst({ where: { guidelineId: id, status: 'DRAFT' } }))!;
      const old = await tx.guidelineVersion.updateMany({ where: { guidelineId: id, status: 'PUBLISHED' }, data: { status: 'SUPERSEDED' } });
      await tx.guidelineVersion.update({ where: { id: draft.id }, data: { status: 'PUBLISHED', publishedAt: new Date(), publishedById: actor.id } });
      await tx.guideline.update({ where: { id }, data: { updatedAt: new Date() } });
      await this.audit.log({ action: 'guideline.published', actor, target: { type: 'guideline', id }, detail: { version: draft.version, superseded: old.count > 0 } }, tx);
    });
    return this.get(actor, id);
  }

  async diff(actor: AuthUser, id: string, from: number, to: number): Promise<GuidelineDiff> {
    const [a, b] = await Promise.all([this.version(actor, id, from), this.version(actor, id, to)]);
    return diff(from, a.rules, to, b.rules);
  }

  /** The guideline context for a request in this project (optional) by someone in these departments. */
  async resolve(actor: AuthUser, projectId: string | null, departmentIds: string[]): Promise<ResolvedContext> {
    if (projectId) await this.projects.require(actor, projectId);
    return resolve(await this.latestLayers(actor.organizationId, projectId, departmentIds));
  }

  /** Latest published layers for a context. The CALLER must already have checked project access. */
  async latestLayers(organizationId: string, projectId: string | null, departmentIds: string[]): Promise<PinnableLayer[]> {
    const depts = departmentIds.length ? { in: departmentIds } : undefined;
    const rows = await this.prisma.db.guideline.findMany({
      where: {
        organizationId,
        OR: [
          { scope: 'GLOBAL' },
          ...(depts ? [{ scope: 'DEPARTMENT' as const, departmentId: depts, department: { deletedAt: null } }] : []),
          ...(projectId ? [{ scope: 'PROJECT' as const, projectId }] : []),
          ...(projectId && depts ? [{ scope: 'PROJECT_DEPARTMENT' as const, projectId, departmentId: depts }] : []),
        ],
      },
      include: { versions: { where: { status: 'PUBLISHED' }, include: { rules: { select: ruleSelect, orderBy: { position: 'asc' } } } } },
    });
    return rows.flatMap((g) => {
      const v = g.versions[0];
      return v ? [{ guidelineId: g.id, versionId: v.id, title: g.title, scope: g.scope, version: v.version, rules: v.rules }] : [];
    });
  }

  /** Layers for exact (pinned) versions, so a conversation keeps the context it started with. */
  async pinnedLayers(versionIds: string[]): Promise<PinnableLayer[]> {
    if (!versionIds.length) return [];
    const rows = await this.prisma.db.guidelineVersion.findMany({
      where: { id: { in: versionIds }, status: { not: 'DRAFT' } },
      include: { guideline: { select: { id: true, title: true, scope: true } }, rules: { select: ruleSelect, orderBy: { position: 'asc' } } },
    });
    return rows.map((v) => ({ guidelineId: v.guideline.id, versionId: v.id, title: v.guideline.title, scope: v.guideline.scope, version: v.version, rules: v.rules }));
  }

  // ---- internals ----

  /** 404 unless the caller may see the guideline (project guidelines follow project access). */
  private async load(actor: AuthUser, id: string) {
    const g = await this.prisma.db.guideline.findFirst({ where: { id, organizationId: actor.organizationId }, include });
    if (!g) throw new NotFoundException('Guideline not found');
    let role: 'ADMIN' | 'MEMBER' | null = null;
    if (g.projectId) {
      try {
        role = (await this.projects.require(actor, g.projectId)).access.role;
      } catch {
        throw new NotFoundException('Guideline not found');
      }
    }
    return { g, access: guidelineAccess(actor, role, !!g.projectId) };
  }

  private async requireEdit(actor: AuthUser, id: string) {
    const r = await this.load(actor, id);
    if (!r.access.canEdit) throw new ForbiddenException('You can read these guidelines but not edit them');
    return r;
  }

  /** Draft vs itself and vs every published guideline that can apply together with it (anything not tied to a different project). */
  private async conflicts(tx: Tx, g: Row): Promise<ConflictReport> {
    const draft = await tx.guidelineVersion.findFirst({ where: { guidelineId: g.id, status: 'DRAFT' }, include: { rules: { select: ruleSelect, orderBy: { position: 'asc' } } } });
    if (!draft) throw new NotFoundException('There is no draft to check');
    const others = await tx.guideline.findMany({
      where: { organizationId: g.organizationId, id: { not: g.id }, ...(g.projectId ? { OR: [{ projectId: null }, { projectId: g.projectId }] } : {}) },
      select: { title: true, scope: true, versions: { where: { status: 'PUBLISHED' }, select: { version: true, rules: { select: ruleSelect } } } },
    });
    const source = (rules: GuidelineRuleView[], title: string, scope: Row['scope'], version: number | null): SourcedRule[] =>
      rules.map((r) => ({ ...r, guideline: title, scope, version }));
    return checkConflicts(
      source(draft.rules, g.title, g.scope, null),
      others.flatMap((o) => (o.versions[0] ? source(o.versions[0].rules, o.title, o.scope, o.versions[0].version) : [])),
    );
  }

  private summary(g: Row, access: GuidelineAccess): GuidelineSummary {
    const published = g.versions.find((v) => v.status === 'PUBLISHED');
    return {
      id: g.id,
      scope: g.scope,
      title: g.title,
      project: g.project,
      department: g.department,
      published: published ? { version: published.version, publishedAt: published.publishedAt!.toISOString() } : null,
      hasDraft: access.canEdit && g.versions.some((v) => v.status === 'DRAFT'),
      access,
      updatedAt: g.updatedAt.toISOString(),
    };
  }
}
