import type { PrismaClient } from '@companyai/database';
import { DEFAULT_DEPARTMENTS, PERMISSIONS, ROLE_KEYS, ROLE_PERMISSIONS, type PermissionKey } from '@companyai/shared';
import { hashPassword } from './auth/password';

const ROLE_NAMES = { SUPER_ADMIN: 'Super Admin', PROJECT_ADMIN: 'Project Admin', TEAM_MEMBER: 'Team Member' } as const;

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'company';

/**
 * Idempotent: makes roles, permissions and grants match `@companyai/shared` exactly,
 * and ensures the organization and default departments exist. Returns the organization id.
 */
export async function seedReferenceData(db: PrismaClient, orgName: string): Promise<string> {
  return db.$transaction(async (tx) => {
    const org = await tx.organization.upsert({ where: { slug: slugify(orgName) }, update: {}, create: { name: orgName, slug: slugify(orgName) } });

    const permIds = new Map<string, string>();
    for (const [key, description] of Object.entries(PERMISSIONS)) {
      const p = await tx.permission.upsert({ where: { key }, update: { description }, create: { key, description } });
      permIds.set(key, p.id);
    }
    await tx.permission.deleteMany({ where: { key: { notIn: Object.keys(PERMISSIONS) } } });

    for (const key of ROLE_KEYS) {
      const role = await tx.role.upsert({ where: { key }, update: { name: ROLE_NAMES[key] }, create: { key, name: ROLE_NAMES[key] } });
      const wanted = ROLE_PERMISSIONS[key].map((p: PermissionKey) => permIds.get(p)!);
      await tx.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: { notIn: wanted } } });
      await tx.rolePermission.createMany({ data: wanted.map((permissionId) => ({ roleId: role.id, permissionId })), skipDuplicates: true });
    }

    for (const d of DEFAULT_DEPARTMENTS) {
      await tx.department.upsert({
        where: { organizationId_key: { organizationId: org.id, key: d.key } },
        update: {},
        create: { organizationId: org.id, key: d.key, name: d.name },
      });
    }
    return org.id;
  });
}

/** Creates the first Super Admin if that email does not exist yet. Never changes an existing user. */
export async function ensureSuperAdmin(db: PrismaClient, organizationId: string, email: string, password: string, name = 'Super Admin') {
  const normalized = email.trim().toLowerCase();
  if (await db.user.findUnique({ where: { email: normalized } })) return { created: false };
  const role = await db.role.findUniqueOrThrow({ where: { key: 'SUPER_ADMIN' } });
  const passwordHash = await hashPassword(password);
  await db.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { organizationId, email: normalized, name, passwordHash, roles: { create: { roleId: role.id } } },
    });
    await tx.auditLog.create({ data: { action: 'seed.super_admin_created', organizationId, targetType: 'user', targetId: user.id } });
  });
  return { created: true };
}
