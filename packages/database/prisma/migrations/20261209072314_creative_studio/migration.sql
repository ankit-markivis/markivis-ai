-- CreateEnum
CREATE TYPE "AssetKind" AS ENUM ('GENERATED', 'EDITED', 'VARIATION', 'UPLOAD');

-- CreateEnum
CREATE TYPE "CreativeJobKind" AS ENUM ('GENERATE', 'EDIT', 'VARIATION');

-- CreateEnum
CREATE TYPE "CreativeJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- DropIndex
DROP INDEX "usage_events_org_kind_created";

-- DropIndex
DROP INDEX "usage_limits_one_per_target";

-- AlterTable
ALTER TABLE "chat_messages" ADD COLUMN     "proposal" JSONB;

-- CreateTable
CREATE TABLE "creative_assets" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "kind" "AssetKind" NOT NULL,
    "storage_key" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "prompt" TEXT,
    "negative_prompt" TEXT,
    "params" JSONB NOT NULL DEFAULT '{}',
    "ai_model_id" UUID,
    "provider" TEXT,
    "model_id" TEXT,
    "parent_id" UUID,
    "root_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "review" JSONB,
    "reviewed_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "creative_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "creative_jobs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "agent_id" UUID,
    "kind" "CreativeJobKind" NOT NULL,
    "status" "CreativeJobStatus" NOT NULL DEFAULT 'QUEUED',
    "ai_model_id" UUID,
    "prompt" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "source_asset_id" UUID,
    "result_asset_id" UUID,
    "error" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "creative_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "creative_assets_organization_id_project_id_created_at_idx" ON "creative_assets"("organization_id", "project_id", "created_at");

-- CreateIndex
CREATE INDEX "creative_assets_root_id_idx" ON "creative_assets"("root_id");

-- CreateIndex
CREATE INDEX "creative_assets_parent_id_idx" ON "creative_assets"("parent_id");

-- CreateIndex
CREATE INDEX "creative_assets_created_by_id_idx" ON "creative_assets"("created_by_id");

-- CreateIndex
CREATE INDEX "creative_assets_ai_model_id_idx" ON "creative_assets"("ai_model_id");

-- CreateIndex
CREATE UNIQUE INDEX "creative_assets_organization_id_id_key" ON "creative_assets"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "creative_jobs_result_asset_id_key" ON "creative_jobs"("result_asset_id");

-- CreateIndex
CREATE INDEX "creative_jobs_organization_id_project_id_created_at_idx" ON "creative_jobs"("organization_id", "project_id", "created_at");

-- CreateIndex
CREATE INDEX "creative_jobs_user_id_created_at_idx" ON "creative_jobs"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "creative_jobs_status_idx" ON "creative_jobs"("status");

-- CreateIndex
CREATE INDEX "creative_jobs_ai_model_id_idx" ON "creative_jobs"("ai_model_id");

-- CreateIndex
CREATE INDEX "creative_jobs_source_asset_id_idx" ON "creative_jobs"("source_asset_id");

-- AddForeignKey
ALTER TABLE "creative_assets" ADD CONSTRAINT "creative_assets_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_assets" ADD CONSTRAINT "creative_assets_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_assets" ADD CONSTRAINT "creative_assets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_assets" ADD CONSTRAINT "creative_assets_ai_model_id_fkey" FOREIGN KEY ("ai_model_id") REFERENCES "ai_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_assets" ADD CONSTRAINT "creative_assets_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "creative_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_jobs" ADD CONSTRAINT "creative_jobs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_jobs" ADD CONSTRAINT "creative_jobs_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_jobs" ADD CONSTRAINT "creative_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_jobs" ADD CONSTRAINT "creative_jobs_ai_model_id_fkey" FOREIGN KEY ("ai_model_id") REFERENCES "ai_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_jobs" ADD CONSTRAINT "creative_jobs_source_asset_id_fkey" FOREIGN KEY ("source_asset_id") REFERENCES "creative_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_jobs" ADD CONSTRAINT "creative_jobs_result_asset_id_fkey" FOREIGN KEY ("result_asset_id") REFERENCES "creative_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Hand-written additions.
ALTER TABLE "creative_assets"
  ADD CONSTRAINT creative_assets_size_check CHECK (size_bytes > 0),
  ADD CONSTRAINT creative_assets_version_check CHECK (version >= 1),
  ADD CONSTRAINT creative_assets_dimensions_check CHECK ((width IS NULL OR width > 0) AND (height IS NULL OR height > 0));
-- Library listing skips deleted assets.
CREATE INDEX creative_assets_library ON "creative_assets" (organization_id, project_id, created_at DESC) WHERE deleted_at IS NULL;
-- Full-text search over titles and prompts (tags are matched exactly with the array operators).
CREATE INDEX creative_assets_search ON "creative_assets"
  USING GIN (to_tsvector('english', title || ' ' || coalesce(prompt, '')));
