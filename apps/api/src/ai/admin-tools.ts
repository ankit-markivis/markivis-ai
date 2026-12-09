import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  createProjectSchema,
  createUserSchema,
  PROJECT_ROLES,
  PROJECT_STATUSES,
  ROLE_KEYS,
  updateProjectSchema,
  updateUserSchema,
  type PermissionKey,
} from '@companyai/shared';
import { z } from 'zod';
import { AuthUser } from '../auth/auth.types';
import { escapeLike, PrismaService } from '../prisma/prisma.service';
import { ProjectsService } from '../projects/projects.service';
import { UsersService } from '../users/users.service';

export interface Preview {
  title: string;
  lines: string[];
}

interface Base {
  name: string;
  description: string;
  input: z.ZodType;
  /** Checked when the call is made AND again when a change is confirmed. */
  permission: PermissionKey;
}
/** Runs immediately; must never write. */
export interface ReadTool extends Base {
  kind: 'read';
  run(actor: AuthUser, input: never): Promise<unknown>;
}
/** Never runs from the model: only `preview` does. `execute` runs after the proposing admin confirms. */
export interface WriteTool extends Base {
  kind: 'write';
  preview(actor: AuthUser, input: never): Promise<Preview>;
  execute(actor: AuthUser, input: never): Promise<{ result: unknown; secret?: { label: string; value: string } }>;
}
export type AdminTool = ReadTool | WriteTool;

// Typed helpers: keep each tool's input type tied to its schema.
const read = <S extends z.ZodType>(t: Omit<ReadTool, 'kind' | 'run' | 'input'> & { input: S; run(a: AuthUser, i: z.output<S>): Promise<unknown> }) =>
  ({ ...t, kind: 'read' }) as ReadTool;
const write = <S extends z.ZodType>(
  t: Omit<WriteTool, 'kind' | 'preview' | 'execute' | 'input'> & {
    input: S;
    preview(a: AuthUser, i: z.output<S>): Promise<Preview>;
    execute(a: AuthUser, i: z.output<S>): Promise<{ result: unknown; secret?: { label: string; value: string } }>;
  },
) => ({ ...t, kind: 'write' }) as WriteTool;

const list = (xs: readonly string[]) => (xs.length ? xs.join(', ') : 'none');
const change = (label: string, from: unknown, to: unknown) => `${label}: ${String(from ?? '—')} → ${String(to ?? '—')}`;

/** The Admin AI's complete capability list. The model can do nothing that is not here. */
@Injectable()
export class AdminTools {
  readonly all: AdminTool[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly projects: ProjectsService,
  ) {
    this.all = [
      // ---- Lookups ----
      read({
        name: 'find_users',
        description: 'Find users in the organization by name or email, role or status. Returns at most 25.',
        permission: 'users.read',
        input: z.object({
          query: z.string().trim().max(100).optional().describe('Part of a name or email'),
          role: z.enum(ROLE_KEYS).optional(),
          status: z.enum(['ACTIVE', 'DISABLED']).optional(),
        }),
        run: async (actor, i) => {
          const rows = await this.prisma.db.user.findMany({
            where: {
              organizationId: actor.organizationId,
              deletedAt: null,
              status: i.status,
              ...(i.role ? { roles: { some: { role: { key: i.role } } } } : {}),
              ...(i.query ? { OR: [{ name: { contains: escapeLike(i.query), mode: 'insensitive' } }, { email: { contains: escapeLike(i.query), mode: 'insensitive' } }] } : {}),
            },
            select: { id: true, name: true, email: true, status: true, lastLoginAt: true, roles: { select: { role: { select: { key: true } } } }, departments: { select: { department: { select: { name: true } } } } },
            orderBy: { name: 'asc' },
            take: 25,
          });
          return rows.map((u) => ({ ...u, roles: u.roles.map((r) => r.role.key), departments: u.departments.map((d) => d.department.name) }));
        },
      }),
      read({
        name: 'list_departments',
        description: 'List departments with their ids.',
        permission: 'users.read',
        input: z.object({}),
        run: (actor) => this.users.departments(actor),
      }),
      read({
        name: 'list_projects',
        description: 'List projects, optionally filtered by part of the name or by status.',
        permission: 'projects.manage',
        input: z.object({ query: z.string().trim().max(100).optional(), status: z.enum(PROJECT_STATUSES).optional() }),
        run: async (actor, i) => {
          // shortcut: filters in memory over the full list; move into the query when organizations have hundreds of projects.
          const q = i.query?.toLowerCase();
          return (await this.projects.list(actor)).filter((p) => (!q || p.name.toLowerCase().includes(q)) && (!i.status || p.status === i.status));
        },
      }),
      read({
        name: 'get_project',
        description: 'Get one project with its departments and members.',
        permission: 'projects.manage',
        input: z.object({ projectId: z.uuid() }),
        run: (actor, i) => this.projects.get(actor, i.projectId),
      }),
      read({
        name: 'user_access',
        description: 'Show what a user can access: roles, departments and project memberships.',
        permission: 'users.read',
        input: z.object({ userId: z.uuid() }),
        run: async (actor, i) => {
          const u = await this.prisma.db.user.findFirst({
            where: { id: i.userId, organizationId: actor.organizationId, deletedAt: null },
            select: {
              id: true,
              name: true,
              email: true,
              status: true,
              roles: { select: { role: { select: { key: true } } } },
              departments: { select: { department: { select: { name: true } } } },
              projectMemberships: { where: { project: { deletedAt: null } }, select: { role: true, project: { select: { id: true, name: true } } } },
            },
          });
          if (!u) throw new NotFoundException('User not found');
          return {
            ...u,
            roles: u.roles.map((r) => r.role.key),
            departments: u.departments.map((d) => d.department.name),
            projectMemberships: u.projectMemberships.map((m) => ({ projectId: m.project.id, project: m.project.name, role: m.role })),
          };
        },
      }),
      read({
        name: 'search_audit',
        description: 'Search the audit log (newest first). Entries hold ids and changed field names only, never values.',
        permission: 'audit.read',
        input: z.object({
          action: z.string().trim().max(60).optional().describe('Exact action, e.g. user.updated, project.member_added'),
          actorId: z.uuid().optional(),
          targetId: z.uuid().optional(),
          since: z.iso.datetime({ offset: true }).optional(),
          limit: z.number().int().min(1).max(50).default(20),
        }),
        run: async (actor, i) => {
          const rows = await this.prisma.db.auditLog.findMany({
            where: {
              organizationId: actor.organizationId,
              action: i.action,
              actorId: i.actorId,
              targetId: i.targetId,
              ...(i.since ? { createdAt: { gte: new Date(i.since) } } : {}),
            },
            select: { createdAt: true, action: true, targetType: true, targetId: true, detail: true, actor: { select: { id: true, name: true } } },
            orderBy: { createdAt: 'desc' },
            take: i.limit,
          });
          return rows.map((r) => ({ at: r.createdAt.toISOString(), action: r.action, actor: r.actor, targetType: r.targetType, targetId: r.targetId, detail: r.detail }));
        },
      }),

      // ---- Changes (proposed, previewed, executed only after confirmation) ----
      write({
        name: 'create_user',
        description: 'Create a user account. A temporary password is generated and shown only to the admin.',
        permission: 'users.manage',
        input: createUserSchema.omit({ password: true }),
        preview: async (actor, i) => {
          if (await this.prisma.db.user.findUnique({ where: { email: i.email }, select: { id: true } })) throw new ConflictException('A user with this email already exists');
          return {
            title: `Create user ${i.name} <${i.email}>`,
            lines: [`Roles: ${list(i.roles)}`, `Departments: ${list(await this.deptNames(actor, i.departmentIds))}`, 'A temporary password will be generated and shown to you once.'],
          };
        },
        execute: async (actor, i) => {
          const password = randomBytes(12).toString('base64url');
          const u = await this.users.create(actor, { ...i, password });
          return { result: { userId: u.id }, secret: { label: `Temporary password for ${u.email}`, value: password } };
        },
      }),
      write({
        name: 'update_user',
        description: "Change a user's name, roles, departments or status (ACTIVE/DISABLED). Role and status changes sign the user out.",
        permission: 'users.manage',
        input: z.object({ userId: z.uuid(), changes: updateUserSchema }),
        preview: async (actor, { userId, changes: c }) => {
          const u = await this.prisma.db.user.findFirst({
            where: { id: userId, organizationId: actor.organizationId, deletedAt: null },
            select: { name: true, email: true, status: true, roles: { select: { role: { select: { key: true } } } }, departments: { select: { department: { select: { name: true } } } } },
          });
          if (!u) throw new NotFoundException('User not found');
          const lines: string[] = [];
          if (c.name !== undefined) lines.push(change('Name', u.name, c.name));
          if (c.status) lines.push(change('Status', u.status, c.status));
          if (c.roles) lines.push(change('Roles', list(u.roles.map((r) => r.role.key)), list(c.roles)));
          if (c.departmentIds) lines.push(change('Departments', list(u.departments.map((d) => d.department.name)), list(await this.deptNames(actor, c.departmentIds))));
          if (c.roles || c.status) lines.push('They will be signed out everywhere.');
          return { title: `Update ${u.name} <${u.email}>`, lines };
        },
        execute: async (actor, { userId, changes }) => ({ result: { userId: (await this.users.update(actor, userId, changes)).id } }),
      }),
      write({
        name: 'create_project',
        description: 'Create a client or internal project.',
        permission: 'projects.manage',
        input: createProjectSchema,
        preview: async (actor, i) => ({
          title: `Create ${i.kind === 'CLIENT' ? 'client' : 'internal'} project "${i.name}"`,
          lines: [
            ...(i.clientName ? [`Client: ${i.clientName}`] : []),
            `Departments: ${list(await this.deptNames(actor, i.departmentIds))}`,
            ...(i.description ? [`Description: ${i.description.slice(0, 200)}`] : []),
          ],
        }),
        execute: async (actor, i) => ({ result: { projectId: (await this.projects.create(actor, i)).id } }),
      }),
      write({
        name: 'update_project',
        description: "Change a project's name, kind, client name, description, status or departments.",
        permission: 'projects.manage',
        input: z.object({ projectId: z.uuid(), changes: updateProjectSchema }),
        preview: async (actor, { projectId, changes: c }) => {
          const p = await this.projects.get(actor, projectId);
          const lines: string[] = [];
          if (c.name !== undefined) lines.push(change('Name', p.name, c.name));
          if (c.kind) lines.push(change('Kind', p.kind, c.kind));
          if (c.clientName !== undefined) lines.push(change('Client', p.clientName, c.clientName));
          if (c.status) lines.push(change('Status', p.status, c.status));
          if (c.description !== undefined) lines.push('Description: replaced');
          if (c.departmentIds) lines.push(change('Departments', list(p.departments.map((d) => d.name)), list(await this.deptNames(actor, c.departmentIds))));
          return { title: `Update project "${p.name}"`, lines };
        },
        execute: async (actor, { projectId, changes }) => ({ result: { projectId: (await this.projects.update(actor, projectId, changes)).id } }),
      }),
      write({
        name: 'set_project_member',
        description: 'Add a user to a project, or change their project role (ADMIN or MEMBER).',
        permission: 'projects.manage',
        input: z.object({ projectId: z.uuid(), userId: z.uuid(), role: z.enum(PROJECT_ROLES) }),
        preview: async (actor, i) => {
          const [p, u] = await Promise.all([this.projects.get(actor, i.projectId), this.user(actor, i.userId)]);
          const current = p.members.find((m) => m.userId === i.userId);
          const label = (r: string) => (r === 'ADMIN' ? 'Project admin' : 'Member');
          return current
            ? { title: `Change ${u.name}'s role in "${p.name}"`, lines: [change('Role', label(current.role), label(i.role))] }
            : { title: `Add ${u.name} <${u.email}> to "${p.name}"`, lines: [`Role: ${label(i.role)}`] };
        },
        execute: async (actor, i) => {
          await this.projects.setMember(actor, i.projectId, i.userId, i.role);
          return { result: { projectId: i.projectId, userId: i.userId } };
        },
      }),
      write({
        name: 'remove_project_member',
        description: 'Remove a user from a project. Their access ends immediately.',
        permission: 'projects.manage',
        input: z.object({ projectId: z.uuid(), userId: z.uuid() }),
        preview: async (actor, i) => {
          const p = await this.projects.get(actor, i.projectId);
          const m = p.members.find((x) => x.userId === i.userId);
          if (!m) throw new BadRequestException('This user is not a member of the project');
          return { title: `Remove ${m.name} <${m.email}> from "${p.name}"`, lines: ['Their access to the project ends immediately.'] };
        },
        execute: async (actor, i) => {
          await this.projects.removeMember(actor, i.projectId, i.userId);
          return { result: { projectId: i.projectId, userId: i.userId } };
        },
      }),
    ];
  }

  get(name: string): AdminTool | undefined {
    return this.all.find((t) => t.name === name);
  }

  private async user(actor: AuthUser, id: string) {
    const u = await this.prisma.db.user.findFirst({ where: { id, organizationId: actor.organizationId, deletedAt: null }, select: { name: true, email: true } });
    if (!u) throw new NotFoundException('User not found');
    return u;
  }

  private async deptNames(actor: AuthUser, ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.db.department.findMany({ where: { id: { in: ids }, organizationId: actor.organizationId, deletedAt: null }, select: { name: true } });
    if (rows.length !== new Set(ids).size) throw new BadRequestException('Unknown department');
    return rows.map((r) => r.name);
  }
}
