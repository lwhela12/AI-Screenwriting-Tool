BEGIN;
ALTER TABLE ai_requests DROP CONSTRAINT IF EXISTS ai_requests_charged_credits_check;
ALTER TABLE ai_requests ADD CONSTRAINT ai_requests_charged_credits_check CHECK (charged_credits >= 0);
ALTER TABLE ai_requests DROP CONSTRAINT IF EXISTS ai_requests_state_check;
ALTER TABLE ai_requests ADD CONSTRAINT ai_requests_state_check CHECK (state IN ('reserved', 'completed', 'cancelled'));
COMMIT;
