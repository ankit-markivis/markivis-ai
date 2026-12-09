-- Hand-written guards for the usage tables (Prisma cannot express these).

-- usage_events is append-only. The only allowed change is the FK action nulling ai_model_id when a model is deleted
-- (referential actions run as triggers, so they arrive here with pg_trigger_depth() > 1).
CREATE FUNCTION usage_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 AND (to_jsonb(NEW) - 'ai_model_id') = (to_jsonb(OLD) - 'ai_model_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'usage_events is append-only';
END $$;
CREATE TRIGGER usage_events_no_update_delete BEFORE UPDATE OR DELETE ON "usage_events"
  FOR EACH ROW EXECUTE FUNCTION usage_events_append_only();

-- Price entries never change; they go away only with their model (cascade).
CREATE FUNCTION model_prices_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'model_prices rows are immutable: add a new price with a later effective date';
END $$;
CREATE TRIGGER model_prices_no_update_delete BEFORE UPDATE OR DELETE ON "model_prices"
  FOR EACH ROW EXECUTE FUNCTION model_prices_immutable();

ALTER TABLE "usage_events"
  ADD CONSTRAINT usage_events_counts_check CHECK (prompt_tokens >= 0 AND completion_tokens >= 0 AND images >= 0 AND latency_ms >= 0),
  ADD CONSTRAINT usage_events_cost_check CHECK (estimated_cost IS NULL OR (estimated_cost >= 0 AND currency IS NOT NULL));

ALTER TABLE "model_prices"
  ADD CONSTRAINT model_prices_amounts_check CHECK (input_per_million >= 0 AND output_per_million >= 0 AND per_image >= 0),
  ADD CONSTRAINT model_prices_currency_check CHECK (currency ~ '^[A-Z]{3}$');

ALTER TABLE "usage_limits"
  ADD CONSTRAINT usage_limits_amount_check CHECK (amount > 0),
  ADD CONSTRAINT usage_limits_target_check CHECK (
    (scope = 'ORGANIZATION' AND target_id IS NULL) OR (scope = 'USER') OR (scope IN ('DEPARTMENT', 'PROJECT') AND target_id IS NOT NULL)
  );
CREATE UNIQUE INDEX usage_limits_one_per_target ON "usage_limits" (organization_id, scope, target_id, metric, period) NULLS NOT DISTINCT;

-- Period sums by kind for quota checks and dashboards.
CREATE INDEX usage_events_org_kind_created ON "usage_events" (organization_id, kind, created_at);
