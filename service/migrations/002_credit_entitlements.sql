BEGIN;
-- Existing accounts are deliberately ineligible for a fresh trial. Historical usage stays intact.
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS trial_eligible boolean NOT NULL DEFAULT false;
ALTER TABLE app_users ALTER COLUMN trial_eligible SET DEFAULT true;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS trial_started_at timestamptz;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS purchased_credits integer NOT NULL DEFAULT 0;
-- Freeze the cutover month: a dormant legacy account must not receive a new calendar allowance later.
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS credits_migration_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS credits_migrated boolean NOT NULL DEFAULT false;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS current_period_start timestamptz;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS payment_confirmed boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS credit_periods (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('trial','plus','pro','legacy')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  credit_limit integer NOT NULL CHECK (credit_limit >= 0),
  used_credits integer NOT NULL DEFAULT 0 CHECK (used_credits >= 0),
  subscription_id text,
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS credit_periods_user_idx ON credit_periods(user_id, ends_at);
CREATE INDEX IF NOT EXISTS ai_requests_created_idx ON ai_requests(created_at);
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS credit_period_id text REFERENCES credit_periods(id);
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS included_reserved integer NOT NULL DEFAULT 0;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS purchased_reserved integer NOT NULL DEFAULT 0;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;
CREATE TABLE IF NOT EXISTS credit_purchases (
  payment_intent_id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  price_id text NOT NULL,
  granted_credits integer NOT NULL CHECK (granted_credits > 0),
  refunded_credits integer NOT NULL DEFAULT 0 CHECK (refunded_credits >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE credit_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_purchases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON credit_periods, credit_purchases FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON credit_periods, credit_purchases FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON credit_periods, credit_purchases FROM authenticated; END IF;
END $$;
COMMIT;
