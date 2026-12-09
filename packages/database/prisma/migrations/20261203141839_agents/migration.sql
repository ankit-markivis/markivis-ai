-- CreateEnum
CREATE TYPE "AgentShareTarget" AS ENUM ('USER', 'PROJECT', 'DEPARTMENT');

-- CreateEnum
CREATE TYPE "AgentSharePermission" AS ENUM ('USE', 'EDIT');

-- CreateTable
CREATE TABLE "agents" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "instructions" TEXT NOT NULL,
    "conversation_starters" TEXT[],
    "project_id" UUID,
    "tools" TEXT[],
    "current_version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_versions" (
    "agent_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "edited_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_versions_pkey" PRIMARY KEY ("agent_id","version")
);

-- CreateTable
CREATE TABLE "agent_shares" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "target_type" "AgentShareTarget" NOT NULL,
    "user_id" UUID,
    "project_id" UUID,
    "department_id" UUID,
    "permission" "AgentSharePermission" NOT NULL DEFAULT 'USE',
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "agent_shares_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agents_organization_id_owner_id_idx" ON "agents"("organization_id", "owner_id");

-- CreateIndex
CREATE INDEX "agents_project_id_idx" ON "agents"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "agents_organization_id_id_key" ON "agents"("organization_id", "id");

-- CreateIndex
CREATE INDEX "agent_versions_edited_by_id_idx" ON "agent_versions"("edited_by_id");

-- CreateIndex
CREATE INDEX "agent_shares_organization_id_user_id_idx" ON "agent_shares"("organization_id", "user_id");

-- CreateIndex
CREATE INDEX "agent_shares_organization_id_project_id_idx" ON "agent_shares"("organization_id", "project_id");

-- CreateIndex
CREATE INDEX "agent_shares_organization_id_department_id_idx" ON "agent_shares"("organization_id", "department_id");

-- CreateIndex
CREATE INDEX "agent_shares_created_by_id_idx" ON "agent_shares"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "agent_shares_agent_id_user_id_key" ON "agent_shares"("agent_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "agent_shares_agent_id_project_id_key" ON "agent_shares"("agent_id", "project_id");

-- CreateIndex
CREATE UNIQUE INDEX "agent_shares_agent_id_department_id_key" ON "agent_shares"("agent_id", "department_id");

-- AddForeignKey
ALTER TABLE "agents" ADD CONSTRAINT "agents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agents" ADD CONSTRAINT "agents_organization_id_owner_id_fkey" FOREIGN KEY ("organization_id", "owner_id") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agents" ADD CONSTRAINT "agents_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_versions" ADD CONSTRAINT "agent_versions_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_versions" ADD CONSTRAINT "agent_versions_edited_by_id_fkey" FOREIGN KEY ("edited_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_shares" ADD CONSTRAINT "agent_shares_organization_id_agent_id_fkey" FOREIGN KEY ("organization_id", "agent_id") REFERENCES "agents"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_shares" ADD CONSTRAINT "agent_shares_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_shares" ADD CONSTRAINT "agent_shares_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_shares" ADD CONSTRAINT "agent_shares_organization_id_department_id_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_shares" ADD CONSTRAINT "agent_shares_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---- Hand-written ----
-- A share names exactly one target, and it matches target_type.
ALTER TABLE "agent_shares" ADD CONSTRAINT "agent_shares_one_target" CHECK (
  ("target_type" = 'USER'       AND "user_id" IS NOT NULL AND "project_id" IS NULL     AND "department_id" IS NULL) OR
  ("target_type" = 'PROJECT'    AND "user_id" IS NULL     AND "project_id" IS NOT NULL AND "department_id" IS NULL) OR
  ("target_type" = 'DEPARTMENT' AND "user_id" IS NULL     AND "project_id" IS NULL     AND "department_id" IS NOT NULL)
);
-- Edit rights can only be given to named people, never to a whole project or department.
ALTER TABLE "agent_shares" ADD CONSTRAINT "agent_shares_edit_only_for_users" CHECK ("permission" = 'USE' OR "target_type" = 'USER');

-- Agent history is insert-only.
CREATE FUNCTION agent_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'agent_versions is insert-only';
END $$;
CREATE TRIGGER agent_versions_no_update BEFORE UPDATE ON "agent_versions"
  FOR EACH ROW EXECUTE FUNCTION agent_versions_immutable();
