-- CreateEnum
CREATE TYPE "ModelCapability" AS ENUM ('CHAT', 'TOOLS', 'VISION', 'IMAGE');

-- CreateEnum
CREATE TYPE "AdminMessageRole" AS ENUM ('USER', 'ASSISTANT', 'TOOL', 'NOTE');

-- CreateEnum
CREATE TYPE "AdminActionStatus" AS ENUM ('PROPOSED', 'EXECUTING', 'EXECUTED', 'FAILED', 'REJECTED');

-- CreateTable
CREATE TABLE "ai_models" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'huggingface',
    "model_id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "capabilities" "ModelCapability"[],
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "is_admin_ai" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_conversations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "admin_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "role" "AdminMessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "tool_calls" JSONB,
    "tool_call_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_actions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "proposed_by_id" UUID NOT NULL,
    "tool" TEXT NOT NULL,
    "tool_call_id" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "preview" JSONB NOT NULL,
    "status" "AdminActionStatus" NOT NULL DEFAULT 'PROPOSED',
    "result" JSONB,
    "error" TEXT,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_actions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_models_created_by_id_idx" ON "ai_models"("created_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_models_organization_id_model_id_key" ON "ai_models"("organization_id", "model_id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_models_organization_id_id_key" ON "ai_models"("organization_id", "id");

-- CreateIndex
CREATE INDEX "admin_conversations_user_id_updated_at_idx" ON "admin_conversations"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "admin_conversations_organization_id_idx" ON "admin_conversations"("organization_id");

-- CreateIndex
CREATE INDEX "admin_messages_conversation_id_created_at_idx" ON "admin_messages"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "admin_actions_conversation_id_created_at_idx" ON "admin_actions"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "admin_actions_organization_id_proposed_by_id_idx" ON "admin_actions"("organization_id", "proposed_by_id");

-- AddForeignKey
ALTER TABLE "ai_models" ADD CONSTRAINT "ai_models_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_models" ADD CONSTRAINT "ai_models_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_conversations" ADD CONSTRAINT "admin_conversations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_conversations" ADD CONSTRAINT "admin_conversations_organization_id_user_id_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_messages" ADD CONSTRAINT "admin_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "admin_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_actions" ADD CONSTRAINT "admin_actions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_actions" ADD CONSTRAINT "admin_actions_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "admin_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_actions" ADD CONSTRAINT "admin_actions_organization_id_proposed_by_id_fkey" FOREIGN KEY ("organization_id", "proposed_by_id") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---- Hand-written ----
-- At most one Admin AI model per organization.
CREATE UNIQUE INDEX "ai_models_one_admin_ai_per_org" ON "ai_models" ("organization_id") WHERE "is_admin_ai";
-- An action leaves PROPOSED only once, and EXECUTING only towards a final state; final states never change.
CREATE FUNCTION admin_actions_status_flow() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  ELSIF (OLD.status = 'PROPOSED' AND NEW.status IN ('EXECUTING', 'REJECTED'))
     OR (OLD.status = 'EXECUTING' AND NEW.status IN ('EXECUTED', 'FAILED')) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'admin_actions: invalid status change % -> %', OLD.status, NEW.status;
END $$;
CREATE TRIGGER admin_actions_status_flow BEFORE UPDATE ON "admin_actions"
  FOR EACH ROW EXECUTE FUNCTION admin_actions_status_flow();
