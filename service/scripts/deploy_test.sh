#!/usr/bin/env bash
# Run in the already-authorized Cloud Shell, only after the scoped access review.
set -euo pipefail

: "${PICA_ACCESS_APPROVED:?Confirm DEPLOY_ACCESS_REVIEW.md before running}"
[[ "$PICA_ACCESS_APPROVED" == yes ]] || exit 1
: "${PICA_IMAGE_DIGEST:?Set the reviewed immutable registry image}"
[[ "$PICA_IMAGE_DIGEST" =~ ^us-east1-docker\.pkg\.dev/pica-510404/pica/service@sha256:[0-9a-f]{64}$ ]] || exit 1
PICA_PREFLIGHT_SCRIPT=${1:?Provide the reviewed provider_preflight.mjs file}
test -f "$PICA_PREFLIGHT_SCRIPT"
: "${PICA_DATABASE_CA_FILE:?Provide the Supabase CA downloaded from Database Settings}"
test -f "$PICA_DATABASE_CA_FILE"
[[ "$(sha256sum "$PICA_DATABASE_CA_FILE" | cut -d ' ' -f 1)" == 700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7 ]] || exit 1
openssl x509 -in "$PICA_DATABASE_CA_FILE" -noout -checkend 0 >/dev/null

PICA_RUNTIME_IDENTITY=pica-managed-ai@pica-510404.iam.gserviceaccount.com
PICA_SECRET_NAMES=(pica-database-url pica-supabase-publishable-key pica-stripe-secret-key pica-stripe-webhook-secret pica-stripe-price-id pica-gemini-api-key)
for PICA_SECRET_NAME in "${PICA_SECRET_NAMES[@]}"; do
  [[ "$(gcloud secrets versions describe 1 --secret="$PICA_SECRET_NAME" --project=pica-510404 --format='value(state)')" == ENABLED ]]
done
for PICA_SECRET_NAME in "${PICA_SECRET_NAMES[@]}"; do
  gcloud secrets add-iam-policy-binding "$PICA_SECRET_NAME" --project=pica-510404 \
    --member="serviceAccount:${PICA_RUNTIME_IDENTITY}" --role=roles/secretmanager.secretAccessor \
    --condition=None --quiet >/dev/null
done

PICA_ENV_FILE=$(mktemp /tmp/pica-test-env.XXXXXX.yaml)
trap 'rm -f "$PICA_ENV_FILE"' EXIT
cat > "$PICA_ENV_FILE" <<'PICA_ENV'
NODE_ENV: "production"
PUBLIC_BASE_URL: "https://pica-managed-ai-587124972197.us-east1.run.app"
DATABASE_SSL: "true"
TRUST_PROXY_HOPS: "1"
SUPABASE_URL: "https://eyvzogflkzkndcftslgh.supabase.co"
ALLOW_LIVE_STRIPE: "false"
BETA_PRO_MODE: "true"
TRIAL_CREDITS: "10000"
MAX_DAILY_RESERVED_CREDITS: "100000"
TEST_ACCOUNT_EMAILS: "lucas@whelanpartners.com"
GEMINI_MODEL: "gemini-3.8-flash"
MONTHLY_CREDIT_LIMIT: "10000"
MAX_OUTPUT_TOKENS: "8192"
MAX_THINKING_TOKENS: "8192"
GEMINI_TIMEOUT_MS: "90000"
PICA_ENV
# Public CA certificate, not a credential. Keep hostname and CA verification on.
python3 - "$PICA_DATABASE_CA_FILE" "$PICA_ENV_FILE" <<'PICA_CA'
import json, pathlib, sys
ca = pathlib.Path(sys.argv[1]).read_text()
with open(sys.argv[2], 'a') as env:
    env.write('DATABASE_CA_CERT: ' + json.dumps(ca) + '\n')
PICA_CA
PICA_SECRETS='DATABASE_URL=pica-database-url:1,SUPABASE_PUBLISHABLE_KEY=pica-supabase-publishable-key:1,STRIPE_SECRET_KEY=pica-stripe-secret-key:1,STRIPE_WEBHOOK_SECRET=pica-stripe-webhook-secret:1,STRIPE_PRICE_ID=pica-stripe-price-id:1,GEMINI_API_KEY=pica-gemini-api-key:1'
PICA_PREFLIGHT_CODE=$(cat "$PICA_PREFLIGHT_SCRIPT")
[[ "$PICA_PREFLIGHT_CODE" != *'@@'* ]] || exit 1
gcloud run jobs deploy pica-preflight --project=pica-510404 --region=us-east1 \
  --image="$PICA_IMAGE_DIGEST" --service-account="$PICA_RUNTIME_IDENTITY" \
  --command=node --args="^@@^--input-type=module@@--eval@@${PICA_PREFLIGHT_CODE}" \
  --tasks=1 --parallelism=1 --max-retries=0 --task-timeout=180s --cpu=1 --memory=512Mi \
  --env-vars-file="$PICA_ENV_FILE" --set-secrets="$PICA_SECRETS" --quiet
gcloud run jobs execute pica-preflight --project=pica-510404 --region=us-east1 --wait --quiet

# Public access occurs only after preflight has completed successfully.
gcloud run deploy pica-managed-ai --project=pica-510404 --region=us-east1 \
  --image="$PICA_IMAGE_DIGEST" --service-account="$PICA_RUNTIME_IDENTITY" \
  --execution-environment=gen2 --ingress=all --default-url --allow-unauthenticated \
  --port=8080 --cpu=1 --memory=512Mi --concurrency=20 --timeout=120s --cpu-throttling \
  --min-instances=0 --max-instances=5 --max=5 \
  --startup-probe='tcpSocket.port=8080,periodSeconds=3,failureThreshold=10' \
  --liveness-probe='httpGet.path=/healthz,httpGet.port=8080,periodSeconds=30' \
  --env-vars-file="$PICA_ENV_FILE" --set-secrets="$PICA_SECRETS" --quiet

# /healthz is an internal probe; Google's frontend reserves that public path.
curl --fail --show-error --silent https://pica-managed-ai-587124972197.us-east1.run.app/v1/config
printf '\n'
gcloud run services describe pica-managed-ai --project=pica-510404 --region=us-east1 \
  --format='yaml(status.url,status.latestReadyRevisionName,status.traffic)'
