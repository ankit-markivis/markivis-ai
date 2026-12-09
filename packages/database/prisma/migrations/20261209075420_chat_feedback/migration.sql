-- CreateEnum
CREATE TYPE "ChatFeedback" AS ENUM ('UP', 'DOWN');


-- AlterTable
ALTER TABLE "chat_messages" ADD COLUMN     "feedback" "ChatFeedback";
