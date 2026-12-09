import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@companyai/database';
import type { CreateUserInput, RoleKey, UpdateUserInput, UserSummary } from '@companyai/shared';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { hashPassword } from '../auth/password';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';

const userSelect = {
  id: true,
  email: true,
  name: true,
  status: true,
  lastLoginAt: true,
  createdAt: true,
  roles: { select: { role: { select: { key: true } } } },
  departments: { select: { department: { select: { id: true, name: true } } } },
} satisfies Prisma.UserSelect;

type Tx = Prisma.TransactionClient;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser): Promise<UserSummary[]> {
    const rows = await this.prisma.db.user.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      select: userSelect,
      orderBy: { name: 'asc' },
    });
    return rows.map(toSummary);
  }

  /** Active colleagues, name and email only: for share pickers. */
  directory(actor: AuthUser) {
    return this.prisma.db.user.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null, status: 'ACTIVE' },
      select: { id: true, name: true, email: true },
      orderBy: { name: 'asc' },
    });
  }

  departments(actor: AuthUser) {
    return this.prisma.db.department.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      select: { id: true, key: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  async create(actor: AuthUser, input: CreateUserInput): Promise<UserSummary> {
    const passwordHash = await hashPassword(input.password);
    try {
      const user = await this.prisma.db.$transaction(async (tx) => {
        const roleIds = await this.roleIds(tx, input.roles);
        await this.assertDepartments(tx, actor.organizationId, input.departmentIds);
        const created = await tx.user.create({
          data: {
            organizationId: actor.organizationId,
            email: input.email,
            name: input.name,
            passwordHash,
            roles: { create: roleIds.map((roleId) => ({ roleId, assignedById: actor.id })) },
          },
          select: { id: true },
        });
        await tx.userDepartment.createMany({
          data: input.departmentIds.map((departmentId) => ({ organizationId: actor.organizationId, userId: created.id, departmentId })),
        });
        await this.audit.log(
          { action: 'user.created', actor, target: { type: 'user', id: created.id }, detail: { roles: input.roles, departments: input.departmentIds.length } },
          tx,
        );
        return tx.user.findUniqueOrThrow({ where: { id: created.id }, select: userSelect });
      });
      return toSummary(user);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('A user with this email already exists');
      }
      throw e;
    }
  }

  async update(actor: AuthUser, id: string, input: UpdateUserInput): Promise<UserSummary> {
    const updated = await this.prisma.db.$transaction(async (tx) => {
      const target = await tx.user.findFirst({
        where: { id, organizationId: actor.organizationId, deletedAt: null },
        select: { id: true, status: true, roles: { select: { role: { select: { key: true } } } } },
      });
      // Users of other organizations are indistinguishable from missing ones.
      if (!target) throw new NotFoundException();

      const wasSuperAdmin = target.roles.some((r) => r.role.key === 'SUPER_ADMIN');
      const losesSuperAdmin = wasSuperAdmin && ((input.roles && !input.roles.includes('SUPER_ADMIN')) || input.status === 'DISABLED');
      if (id === actor.id && (losesSuperAdmin || input.status === 'DISABLED')) {
        throw new BadRequestException('You cannot remove your own Super Admin role or disable your own account');
      }
      if (losesSuperAdmin) await this.assertAnotherSuperAdmin(tx, actor.organizationId, id);

      if (input.roles) {
        const roleIds = await this.roleIds(tx, input.roles);
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.createMany({ data: roleIds.map((roleId) => ({ userId: id, roleId, assignedById: actor.id })) });
      }
      if (input.departmentIds) {
        await this.assertDepartments(tx, actor.organizationId, input.departmentIds);
        await tx.userDepartment.deleteMany({ where: { userId: id } });
        await tx.userDepartment.createMany({
          data: input.departmentIds.map((departmentId) => ({ organizationId: actor.organizationId, userId: id, departmentId })),
        });
      }
      const user = await tx.user.update({
        where: { id },
        data: { name: input.name, status: input.status },
        select: userSelect,
      });
      await this.audit.log({ action: 'user.updated', actor, target: { type: 'user', id }, detail: { fields: Object.keys(input) } }, tx);
      return user;
    });
    // Role or status changes apply immediately: the user must sign in again.
    if (input.roles || input.status) await this.sessions.destroyAllForUser(id);
    return toSummary(updated);
  }

  private async roleIds(tx: Tx, keys: RoleKey[]): Promise<string[]> {
    const roles = await tx.role.findMany({ where: { key: { in: keys } }, select: { id: true } });
    if (roles.length !== new Set(keys).size) throw new BadRequestException('Unknown role');
    return roles.map((r) => r.id);
  }

  private async assertDepartments(tx: Tx, organizationId: string, ids: string[]) {
    if (!ids.length) return;
    const n = await tx.department.count({ where: { id: { in: ids }, organizationId, deletedAt: null } });
    if (n !== new Set(ids).size) throw new BadRequestException('Unknown department');
  }

  private async assertAnotherSuperAdmin(tx: Tx, organizationId: string, excludingUserId: string) {
    const others = await tx.user.count({
      where: {
        organizationId,
        id: { not: excludingUserId },
        status: 'ACTIVE',
        deletedAt: null,
        roles: { some: { role: { key: 'SUPER_ADMIN' } } },
      },
    });
    if (others === 0) throw new BadRequestException('The organization must keep at least one active Super Admin');
  }
}

function toSummary(u: Prisma.UserGetPayload<{ select: typeof userSelect }>): UserSummary {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    status: u.status,
    roles: u.roles.map((r) => r.role.key as RoleKey),
    departments: u.departments.map((d) => d.department),
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
  };
}
