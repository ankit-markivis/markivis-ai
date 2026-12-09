// Wipes and re-seeds the TEST database for end-to-end tests. Refuses any database whose name does not end in _test.
import { createPrismaClient } from '@companyai/database';
import { ensureSuperAdmin, seedReferenceData } from '../seed';

async function main() {
  const url = process.env.DATABASE_URL;
  const { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } = process.env;
  if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('DATABASE_URL must point to a *_test database');
  if (!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD) throw new Error('E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD are required');
  const db = createPrismaClient(url);
  try {
    await db.$executeRawUnsafe(
      'TRUNCATE audit_logs, sessions, document_chunks, documents, conversation_guidelines, chat_messages, conversations, guideline_rules, guideline_versions, guidelines, admin_actions, admin_messages, admin_conversations, ai_models, agent_shares, agent_versions, agents, project_departments, project_members, projects, user_departments, user_roles, users, departments, role_permissions, roles, permissions, organizations CASCADE',
    );
    const org = await seedReferenceData(db, 'E2E Co');
    await ensureSuperAdmin(db, org, E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, 'Erin Admin');
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
