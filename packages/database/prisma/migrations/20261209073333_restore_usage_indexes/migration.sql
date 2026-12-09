-- CreateIndex
CREATE INDEX "usage_events_org_kind_created" ON "usage_events"("organization_id", "kind", "created_at");

-- Hand-written: one limit per target, metric and period (NULL targets count as equal).
-- 20261209072314_creative_studio dropped this index because Prisma cannot model NULLS NOT DISTINCT; recreated here.
CREATE UNIQUE INDEX "usage_limits_one_per_target" ON "usage_limits" (organization_id, scope, target_id, metric, period) NULLS NOT DISTINCT;
