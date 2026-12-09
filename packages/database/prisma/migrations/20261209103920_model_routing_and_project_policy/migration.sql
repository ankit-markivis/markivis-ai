-- CreateEnum
CREATE TYPE "ModelTier" AS ENUM ('LIGHT', 'STANDARD', 'ADVANCED');

-- AlterTable
ALTER TABLE "ai_models" ADD COLUMN     "tier" "ModelTier" NOT NULL DEFAULT 'STANDARD';

-- AlterTable
ALTER TABLE "chat_messages" ADD COLUMN     "route_reason" TEXT;

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "allowed_model_ids" UUID[] DEFAULT ARRAY[]::UUID[];
