-- CreateEnum
CREATE TYPE "GuidelineScope" AS ENUM ('GLOBAL', 'PROJECT', 'DEPARTMENT', 'PROJECT_DEPARTMENT');

-- CreateEnum
CREATE TYPE "GuidelineVersionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "RuleStrength" AS ENUM ('STRICT', 'PREFERENCE');

-- CreateTable
CREATE TABLE "guidelines" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "scope" "GuidelineScope" NOT NULL,
    "project_id" UUID,
    "department_id" UUID,
    "title" TEXT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "guidelines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guideline_versions" (
    "id" UUID NOT NULL,
    "guideline_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "GuidelineVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "published_by_id" UUID,
    "published_at" TIMESTAMPTZ(3),

    CONSTRAINT "guideline_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guideline_rules" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "section" TEXT NOT NULL,
    "topic" TEXT,
    "value" TEXT,
    "strength" "RuleStrength" NOT NULL,
    "statement" TEXT NOT NULL,

    CONSTRAINT "guideline_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "guidelines_organization_id_scope_idx" ON "guidelines"("organization_id", "scope");

-- CreateIndex
CREATE INDEX "guidelines_project_id_idx" ON "guidelines"("project_id");

-- CreateIndex
CREATE INDEX "guidelines_department_id_idx" ON "guidelines"("department_id");

-- CreateIndex
CREATE INDEX "guidelines_created_by_id_idx" ON "guidelines"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "guidelines_organization_id_id_key" ON "guidelines"("organization_id", "id");

-- CreateIndex
CREATE INDEX "guideline_versions_created_by_id_idx" ON "guideline_versions"("created_by_id");

-- CreateIndex
CREATE INDEX "guideline_versions_published_by_id_idx" ON "guideline_versions"("published_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "guideline_versions_guideline_id_version_key" ON "guideline_versions"("guideline_id", "version");

-- CreateIndex
CREATE INDEX "guideline_rules_topic_idx" ON "guideline_rules"("topic");

-- CreateIndex
CREATE UNIQUE INDEX "guideline_rules_version_id_position_key" ON "guideline_rules"("version_id", "position");

-- AddForeignKey
ALTER TABLE "guidelines" ADD CONSTRAINT "guidelines_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guidelines" ADD CONSTRAINT "guidelines_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guidelines" ADD CONSTRAINT "guidelines_organization_id_department_id_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guidelines" ADD CONSTRAINT "guidelines_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guideline_versions" ADD CONSTRAINT "guideline_versions_guideline_id_fkey" FOREIGN KEY ("guideline_id") REFERENCES "guidelines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guideline_versions" ADD CONSTRAINT "guideline_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guideline_versions" ADD CONSTRAINT "guideline_versions_published_by_id_fkey" FOREIGN KEY ("published_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guideline_rules" ADD CONSTRAINT "guideline_rules_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "guideline_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---- Hand-written ----
-- Scope shape: GLOBAL has no target, DEPARTMENT a department, PROJECT a project, PROJECT_DEPARTMENT both.
ALTER TABLE "guidelines" ADD CONSTRAINT "guidelines_scope_shape" CHECK (
  ("scope" = 'GLOBAL'             AND "project_id" IS NULL     AND "department_id" IS NULL) OR
  ("scope" = 'DEPARTMENT'         AND "project_id" IS NULL     AND "department_id" IS NOT NULL) OR
  ("scope" = 'PROJECT'            AND "project_id" IS NOT NULL AND "department_id" IS NULL) OR
  ("scope" = 'PROJECT_DEPARTMENT' AND "project_id" IS NOT NULL AND "department_id" IS NOT NULL)
);
-- One guideline document per scope target.
CREATE UNIQUE INDEX "guidelines_one_per_target" ON "guidelines" (
  "organization_id", "scope",
  COALESCE("project_id", '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE("department_id", '00000000-0000-0000-0000-000000000000'::uuid)
);
-- At most one draft and one published version per guideline.
CREATE UNIQUE INDEX "guideline_versions_one_draft" ON "guideline_versions" ("guideline_id") WHERE "status" = 'DRAFT';
CREATE UNIQUE INDEX "guideline_versions_one_published" ON "guideline_versions" ("guideline_id") WHERE "status" = 'PUBLISHED';

-- Published and superseded versions are frozen. Allowed: editing a DRAFT's note, DRAFT -> PUBLISHED, PUBLISHED -> SUPERSEDED, deleting a DRAFT.
CREATE FUNCTION guideline_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'DRAFT' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'guideline_versions: only drafts can be deleted';
  END IF;
  IF NEW.id <> OLD.id OR NEW.guideline_id <> OLD.guideline_id OR NEW.version <> OLD.version OR NEW.created_by_id <> OLD.created_by_id THEN
    RAISE EXCEPTION 'guideline_versions: identity columns are immutable';
  END IF;
  IF OLD.status = 'DRAFT' AND NEW.status IN ('DRAFT', 'PUBLISHED') THEN RETURN NEW; END IF;
  IF OLD.status = 'PUBLISHED' AND NEW.status = 'SUPERSEDED' AND NEW.note IS NOT DISTINCT FROM OLD.note
     AND NEW.published_at IS NOT DISTINCT FROM OLD.published_at AND NEW.published_by_id IS NOT DISTINCT FROM OLD.published_by_id THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'guideline_versions: % version cannot change (to %)', OLD.status, NEW.status;
END $$;
CREATE TRIGGER guideline_versions_guard BEFORE UPDATE OR DELETE ON "guideline_versions"
  FOR EACH ROW EXECUTE FUNCTION guideline_versions_guard();

-- Rules can only change while their version is a draft. (When a draft is deleted, its rules go by cascade: the parent is already gone.)
CREATE FUNCTION guideline_rules_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s "GuidelineVersionStatus";
BEGIN
  SELECT status INTO s FROM "guideline_versions" WHERE id = COALESCE(NEW.version_id, OLD.version_id);
  IF s IS NULL OR s = 'DRAFT' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION 'guideline_rules: rules of a % version are frozen', s;
END $$;
CREATE TRIGGER guideline_rules_guard BEFORE INSERT OR UPDATE OR DELETE ON "guideline_rules"
  FOR EACH ROW EXECUTE FUNCTION guideline_rules_guard();
