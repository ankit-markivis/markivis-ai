-- CreateEnum
CREATE TYPE "UsageKind" AS ENUM ('CHAT', 'ADMIN_AI', 'EMBEDDING', 'IMAGE', 'REVIEW', 'MODEL_TEST');

-- CreateEnum
CREATE TYPE "UsageStatus" AS ENUM ('SUCCESS', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "LimitScope" AS ENUM ('ORGANIZATION', 'USER', 'DEPARTMENT', 'PROJECT');

-- CreateEnum
CREATE TYPE "LimitMetric" AS ENUM ('REQUESTS', 'TOKENS', 'IMAGES', 'COST');

-- CreateEnum
CREATE TYPE "LimitPeriod" AS ENUM ('DAY', 'MONTH');

-- AlterTable
ALTER TABLE "ai_models" ADD COLUMN     "allowed_roles" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "usage_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID,
    "project_id" UUID,
    "agent_id" UUID,
    "ai_model_id" UUID,
    "provider" TEXT NOT NULL,
    "model_id" TEXT NOT NULL,
    "kind" "UsageKind" NOT NULL,
    "status" "UsageStatus" NOT NULL,
    "prompt_tokens" INTEGER NOT NULL DEFAULT 0,
    "completion_tokens" INTEGER NOT NULL DEFAULT 0,
    "images" INTEGER NOT NULL DEFAULT 0,
    "latency_ms" INTEGER NOT NULL,
    "estimated_cost" DECIMAL(14,6),
    "currency" CHAR(3),
    "price_id" UUID,
    "error_code" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_prices" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "ai_model_id" UUID NOT NULL,
    "input_per_million" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "output_per_million" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "per_image" DECIMAL(14,6) NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "effective_from" TIMESTAMPTZ(3) NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "model_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_limits" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "scope" "LimitScope" NOT NULL,
    "target_id" UUID,
    "metric" "LimitMetric" NOT NULL,
    "period" "LimitPeriod" NOT NULL,
    "amount" DECIMAL(14,4) NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "usage_limits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "usage_events_organization_id_created_at_idx" ON "usage_events"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "usage_events_organization_id_user_id_created_at_idx" ON "usage_events"("organization_id", "user_id", "created_at");

-- CreateIndex
CREATE INDEX "usage_events_organization_id_project_id_created_at_idx" ON "usage_events"("organization_id", "project_id", "created_at");

-- CreateIndex
CREATE INDEX "usage_events_ai_model_id_idx" ON "usage_events"("ai_model_id");

-- CreateIndex
CREATE INDEX "usage_events_user_id_idx" ON "usage_events"("user_id");

-- CreateIndex
CREATE INDEX "model_prices_ai_model_id_effective_from_idx" ON "model_prices"("ai_model_id", "effective_from");

-- CreateIndex
CREATE INDEX "model_prices_organization_id_ai_model_id_idx" ON "model_prices"("organization_id", "ai_model_id");

-- CreateIndex
CREATE INDEX "model_prices_created_by_id_idx" ON "model_prices"("created_by_id");

-- CreateIndex
CREATE INDEX "usage_limits_organization_id_idx" ON "usage_limits"("organization_id");

-- CreateIndex
CREATE INDEX "usage_limits_created_by_id_idx" ON "usage_limits"("created_by_id");

-- AddForeignKey
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_ai_model_id_fkey" FOREIGN KEY ("ai_model_id") REFERENCES "ai_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_prices" ADD CONSTRAINT "model_prices_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_prices" ADD CONSTRAINT "model_prices_organization_id_ai_model_id_fkey" FOREIGN KEY ("organization_id", "ai_model_id") REFERENCES "ai_models"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_prices" ADD CONSTRAINT "model_prices_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_limits" ADD CONSTRAINT "usage_limits_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_limits" ADD CONSTRAINT "usage_limits_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
