BEGIN;

ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS provider text;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS input_tokens integer CHECK (input_tokens >= 0);
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS cache_write_tokens integer CHECK (cache_write_tokens >= 0);
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS cache_read_tokens integer CHECK (cache_read_tokens >= 0);
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS output_tokens integer CHECK (output_tokens >= 0);
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS estimated_cost_microdollars integer CHECK (estimated_cost_microdollars >= 0);
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS error_code text;

CREATE INDEX IF NOT EXISTS ai_requests_user_created_idx ON ai_requests(user_id, created_at DESC);

CREATE OR REPLACE VIEW beta_usage_summary
WITH (security_invoker = true) AS
SELECT
  u.id AS user_id,
  u.email,
  COUNT(r.request_id) FILTER (WHERE r.state = 'completed') AS completed_requests,
  COUNT(r.request_id) FILTER (WHERE r.state = 'cancelled') AS cancelled_requests,
  COUNT(r.request_id) FILTER (WHERE r.state = 'reserved') AS stalled_requests,
  COALESCE(SUM(r.charged_credits) FILTER (WHERE r.state = 'completed'), 0) AS total_charged_credits,
  COALESCE(SUM(r.input_tokens) FILTER (WHERE r.state = 'completed'), 0) AS total_input_tokens,
  COALESCE(SUM(r.cache_write_tokens) FILTER (WHERE r.state = 'completed'), 0) AS total_cache_write_tokens,
  COALESCE(SUM(r.cache_read_tokens) FILTER (WHERE r.state = 'completed'), 0) AS total_cache_read_tokens,
  COALESCE(SUM(r.output_tokens) FILTER (WHERE r.state = 'completed'), 0) AS total_output_tokens,
  ROUND(
    COALESCE(SUM(r.estimated_cost_microdollars) FILTER (WHERE r.state = 'completed'), 0)::numeric / 1000000.0,
    4
  ) AS estimated_cost_usd,
  MAX(r.created_at) AS last_request_at
FROM app_users u
LEFT JOIN ai_requests r ON r.user_id = u.id
GROUP BY u.id, u.email;

REVOKE ALL ON beta_usage_summary FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON beta_usage_summary FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON beta_usage_summary FROM authenticated; END IF;
END $$;

COMMIT;
