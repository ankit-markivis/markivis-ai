import { createPrismaClient } from '@companyai/database';
import { password as passwordSchema } from '@companyai/shared';
import { ensureSuperAdmin, seedReferenceData } from '../seed';

async function main() {
  const { DATABASE_URL, ORG_NAME = 'Company', BOOTSTRAP_SUPER_ADMIN_EMAIL, BOOTSTRAP_SUPER_ADMIN_PASSWORD } = process.env;
  if (!DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const db = createPrismaClient(DATABASE_URL);
  try {
    const orgId = await seedReferenceData(db, ORG_NAME);
    console.log(`Reference data OK (organization "${ORG_NAME}")`);
    if (!BOOTSTRAP_SUPER_ADMIN_EMAIL || !BOOTSTRAP_SUPER_ADMIN_PASSWORD) {
      console.log('BOOTSTRAP_SUPER_ADMIN_EMAIL/PASSWORD not set: no Super Admin created.');
      return;
    }
    if (!passwordSchema.safeParse(BOOTSTRAP_SUPER_ADMIN_PASSWORD).success) throw new Error('BOOTSTRAP_SUPER_ADMIN_PASSWORD must be at least 12 characters');
    const { created } = await ensureSuperAdmin(db, orgId, BOOTSTRAP_SUPER_ADMIN_EMAIL, BOOTSTRAP_SUPER_ADMIN_PASSWORD);
    console.log(created ? `Super Admin ${BOOTSTRAP_SUPER_ADMIN_EMAIL} created.` : `Super Admin ${BOOTSTRAP_SUPER_ADMIN_EMAIL} already exists (unchanged).`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
