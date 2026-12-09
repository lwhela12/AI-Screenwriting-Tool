# Deploy the managed API to Cloud Run

These commands are a release procedure, not evidence of a live deployment. Run
them in Bash in Google Cloud Shell (which has `gcloud`) or an authenticated local
Google Cloud SDK. Use an explicitly selected, billing-enabled project. Never
upload the repository or a working `.env` file to Cloud Build.

## Current Pica test deployment

`scripts/deploy_test.sh` is the reviewed, project-specific path for the initial
test service. The approved scope is in `DEPLOY_ACCESS_REVIEW.md`. It skips the
already-applied schema migration, pins six secret versions, gates deployment on
`scripts/provider_preflight.mjs`, and limits access to the approved tester.
Transfer only these reviewed scripts separately from the image source archive.

Supply `PICA_ACCESS_APPROVED=yes`, the reviewed `PICA_IMAGE_DIGEST`, and
`PICA_DATABASE_CA_FILE`; pass the preflight script path as its first argument.
The CA is the public certificate linked by Supabase's Database Settings:
`https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt`.
The script checks its reviewed SHA-256 and expiry, then supplies it through the
nonsecret `DATABASE_CA_CERT` environment setting. Certificate and hostname
verification remain enabled; no additional secret permission is needed.
Provider diagnostic failures print only fixed stage labels and allowlisted error
codes, never raw errors or credential values.

## 1. Validate and package locally

From the repository root:

```bash
npm --prefix service run typecheck
npm --prefix service test
npm --prefix service run build
python3 -m unittest discover -s service/scripts -p 'test_*.py'
python3 service/scripts/package_release.py /tmp/pica-service-release.tar.gz
tar -tzf /tmp/pica-service-release.tar.gz
```

The packager exclusively creates the output file and prints its SHA-256. Choose
a new output path for a subsequent release. It includes only the explicit runtime
source, migration, lockfile, compiler/container inputs and build configuration.
It rejects symlinked inputs, missing files, and unreviewed TypeScript/SQL additions.
It excludes tests, `.env*`, installed dependencies, Git metadata, desktop/client
code and manuscripts. The generated Docker ignore file further restricts the
image build context. Review source changes for hardcoded credentials before
packaging. Repeated packaging of unchanged inputs produces identical bytes.

Upload **only this archive** using Cloud Shell's Upload action. Compare its
`sha256sum` with the local output before extracting:

```bash
set -euo pipefail
sha256sum ~/pica-service-release.tar.gz
PICA_SOURCE_DIR=$(mktemp -d)
tar -xzf ~/pica-service-release.tar.gz -C "$PICA_SOURCE_DIR"
```

The archive is reproducible; rebuilding the container is not guaranteed bit-for-bit
identical because the Dockerfile intentionally tracks the Node 22 base image tag.
The finished image digest identifies exactly what gets deployed.

To check a locally built image, run the isolated smoke test from the repository
root (replace `pica-service:otp8` with the image to validate):

```bash
docker run --rm -i --network none --read-only --memory=256m --cpus=1 \
  --entrypoint=node pica-service:otp8 --input-type=module - \
  < service/scripts/container_smoke.mjs
```

This verifies non-root execution, packaged entrypoints/migrations, HTTP health and
configuration responses, and rejection of account requests without a session.
It uses the real auth adapter with a deliberately invalid provider origin and
network access disabled. It does not validate provider credentials or live flows.

## 2. Select cloud inputs and provision infrastructure separately

Replace the two `REPLACE_...` values. `us-east1` is an example Google region, not
the Supabase AWS region identifier `us-east-2`; choose deliberately.

```bash
export PICA_PROJECT_ID='REPLACE_PROJECT_ID'
export PICA_REGION='us-east1'
export PICA_SERVICE='pica-managed-ai'
export PICA_SUPABASE_REF='REPLACE_SUPABASE_PROJECT_REF'
gcloud auth list --filter=status:ACTIVE --format='value(account)'
gcloud projects describe "$PICA_PROJECT_ID" --format='table(projectId,name,projectNumber)'
export PICA_PROJECT_NUMBER=$(gcloud projects describe "$PICA_PROJECT_ID" --format='value(projectNumber)')
export PICA_URL="https://${PICA_SERVICE}-${PICA_PROJECT_NUMBER}.${PICA_REGION}.run.app"
export PICA_IMAGE="${PICA_REGION}-docker.pkg.dev/${PICA_PROJECT_ID}/pica/service"
export PICA_RUNTIME_SA="pica-managed-ai@${PICA_PROJECT_ID}.iam.gserviceaccount.com"
export PICA_MIGRATION_SA="pica-migrations@${PICA_PROJECT_ID}.iam.gserviceaccount.com"
export PICA_BUILD_SA="pica-build@${PICA_PROJECT_ID}.iam.gserviceaccount.com"
export PICA_SOURCE_BUCKET="gs://${PICA_PROJECT_ID}-pica-build-source"
```

Google's [deterministic service URL](https://cloud.google.com/run/docs/triggering/https-request)
allows `PUBLIC_BASE_URL` and the Stripe webhook URL to be configured before the
service exists. Keep the default `run.app` URL enabled and verify that exact URL
after deployment. Do not guess a hashed `a.run.app` hostname.

An administrator performs the following **one time**; inspect existing resources
and skip creation commands for resources that already exist. Do not ignore an
unexpected permission or creation error. These operations require API enablement,
repository/bucket/service-account creation and IAM administration permissions.

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com --project="$PICA_PROJECT_ID"
gcloud artifacts repositories create pica --repository-format=docker --location="$PICA_REGION" --project="$PICA_PROJECT_ID"
gcloud storage buckets create "$PICA_SOURCE_BUCKET" --location="$PICA_REGION" --uniform-bucket-level-access --public-access-prevention --project="$PICA_PROJECT_ID"
gcloud iam service-accounts create pica-managed-ai --project="$PICA_PROJECT_ID"
gcloud iam service-accounts create pica-migrations --project="$PICA_PROJECT_ID"
gcloud iam service-accounts create pica-build --project="$PICA_PROJECT_ID"
gcloud artifacts repositories add-iam-policy-binding pica --location="$PICA_REGION" --project="$PICA_PROJECT_ID" --member="serviceAccount:${PICA_BUILD_SA}" --role=roles/artifactregistry.writer
gcloud projects add-iam-policy-binding "$PICA_PROJECT_ID" --member="serviceAccount:${PICA_BUILD_SA}" --role=roles/logging.logWriter
gcloud storage buckets add-iam-policy-binding "$PICA_SOURCE_BUCKET" --member="serviceAccount:${PICA_BUILD_SA}" --role=roles/storage.objectViewer
```

The release operator needs Cloud Build submission rights, permission to upload
source objects to the staging bucket, Cloud Run service/job deployment and job
execution rights, permission to act as the three service accounts, and permission
to grant public invocation. Scope these grants to the project/resources. The
build identity has no provider-secret access. Cloud Build uses Cloud Logging
instead of a default logs bucket. Retain the build record and review source/log
retention settings. See [custom build service accounts](https://cloud.google.com/build/docs/securing-builds/configure-user-specified-service-accounts).

## 3. Provision secrets and provider settings

Create these Secret Manager secrets in the selected project using the Console's
secret value input. Do not put values in shell history, source files, screenshots,
build substitutions or chat. Record numeric version IDs for the release.

| Secret name | Value |
| --- | --- |
| `pica-database-url` | Supabase transaction pooler PostgreSQL URL for runtime |
| `pica-migration-database-url` | Supabase session pooler URL for migrations |
| `pica-supabase-publishable-key` | The project's `sb_publishable_...` key |
| `pica-stripe-secret-key` | Dedicated Stripe **restricted test-mode** `rk_test_...` key (a standard `sk_test_...` key is accepted but not preferred) |
| `pica-stripe-webhook-secret` | Signing secret for `${PICA_URL}/v1/billing/webhook` in Stripe test mode |
| `pica-stripe-price-id` | Approved recurring **test-mode** Price ID |
| `pica-gemini-api-key` | Gemini API key authorized for the configured model |

The database URLs must URL-encode the password and omit SSL query overrides
(`sslmode`, `sslrootcert`, etc.). The service enforces certificate/hostname
verification. If necessary, create `pica-database-ca-cert` with the project's
root certificate and add its pinned version to both deployments below. Never
disable TLS to fix connectivity. Keep Resend's credential only in Supabase's
custom SMTP configuration; it is not a Cloud Run secret.

For the restricted Stripe key, grant only **Customers: Write**, **Checkout
Sessions: Write**, **Subscriptions: Read**, and **Billing Portal: Write**. Leave
all other resources at **None** and do not grant Connect access. These permissions
match the API calls in `src/billing.ts`; webhook signature verification uses the
separate signing secret without a Stripe API request. Exercise checkout creation,
open-session reuse, portal creation, and webhook subscription refresh in test mode
before deployment. See [Stripe API keys](https://docs.stripe.com/keys).

Grant `roles/secretmanager.secretAccessor` on individual secrets only. The
runtime identity gets the runtime database secret and the five common provider
secrets. The migration identity gets the migration database secret and the same
common secrets: the current migration entrypoint validates full app configuration,
although it does not call those providers. Neither identity needs access to the
other database secret. Grant each identity the optional CA secret when used.

Apply those IAM bindings after the secrets exist (secret values are never read):

```bash
gcloud secrets add-iam-policy-binding pica-database-url --project="$PICA_PROJECT_ID" --member="serviceAccount:${PICA_RUNTIME_SA}" --role=roles/secretmanager.secretAccessor
gcloud secrets add-iam-policy-binding pica-migration-database-url --project="$PICA_PROJECT_ID" --member="serviceAccount:${PICA_MIGRATION_SA}" --role=roles/secretmanager.secretAccessor
for PICA_SECRET_NAME in pica-supabase-publishable-key pica-stripe-secret-key pica-stripe-webhook-secret pica-stripe-price-id pica-gemini-api-key; do
  for PICA_IDENTITY in "$PICA_RUNTIME_SA" "$PICA_MIGRATION_SA"; do
    gcloud secrets add-iam-policy-binding "$PICA_SECRET_NAME" --project="$PICA_PROJECT_ID" --member="serviceAccount:${PICA_IDENTITY}" --role=roles/secretmanager.secretAccessor
  done
done
# If pica-database-ca-cert exists, grant both identities access to it as well.
```

Complete Supabase Auth/Resend settings from [README.md](README.md), including OTP
templates and 300-second expiry. Register Stripe subscription/invoice events in
test mode using the deterministic endpoint URL; delivery will fail until the
service is deployed. Do not substitute a fake webhook secret for startup.

## 4. Build once and resolve its immutable image digest

```bash
PICA_BUILD_ID=$(gcloud builds submit "$PICA_SOURCE_DIR" \
  --project="$PICA_PROJECT_ID" --region="$PICA_REGION" \
  --config="$PICA_SOURCE_DIR/cloudbuild.yaml" \
  --service-account="projects/${PICA_PROJECT_ID}/serviceAccounts/${PICA_BUILD_SA}" \
  --gcs-source-staging-dir="${PICA_SOURCE_BUCKET}/source" \
  --substitutions="_IMAGE=${PICA_IMAGE}" --timeout=600s --async --format='value(id)')
gcloud builds log "$PICA_BUILD_ID" --stream --region="$PICA_REGION" --project="$PICA_PROJECT_ID"
test "$(gcloud builds describe "$PICA_BUILD_ID" --region="$PICA_REGION" --project="$PICA_PROJECT_ID" --format='value(status)')" = SUCCESS
PICA_DIGEST=$(gcloud builds describe "$PICA_BUILD_ID" --region="$PICA_REGION" --project="$PICA_PROJECT_ID" --format='value(results.images[0].digest)')
[[ "$PICA_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]
export PICA_IMAGE_DIGEST="${PICA_IMAGE}@${PICA_DIGEST}"
printf '%s\n' "$PICA_IMAGE_DIGEST"
```

Stop if the build failed or has no digest. Deploy the digest to both migration job
and service; do not use `latest` or rebuild between them.

## 5. Configure the release, migrate, then deploy

Create a nonsecret environment file **outside** the build source. The allowance
below is illustrative for test mode. Verify Gemini model availability in the
selected provider account before choosing it.

Replace `REPLACE_WITH_APPROVED_TEST_EMAILS` with a comma-separated list of exact
approved tester addresses. Production with Stripe test credentials fails startup
without a valid, nonempty `TEST_ACCOUNT_EMAILS` list. This also blocks sessions
obtained directly from Supabase from spending real Gemini resources through test
subscriptions. Keep the list restricted while testing.

```bash
cat > "$HOME/pica-release-env.yaml" <<EOF
NODE_ENV: "production"
PUBLIC_BASE_URL: "${PICA_URL}"
DATABASE_SSL: "true"
TRUST_PROXY_HOPS: "1"
SUPABASE_URL: "https://${PICA_SUPABASE_REF}.supabase.co"
ALLOW_LIVE_STRIPE: "false"
TEST_ACCOUNT_EMAILS: "REPLACE_WITH_APPROVED_TEST_EMAILS"
GEMINI_MODEL: "gemini-3.8-flash"
MONTHLY_CREDIT_LIMIT: "10000"
MAX_OUTPUT_TOKENS: "8192"
MAX_THINKING_TOKENS: "8192"
GEMINI_TIMEOUT_MS: "90000"
EOF
# Replace each version number with its reviewed numeric version; do not use latest.
PICA_COMMON_SECRETS='SUPABASE_PUBLISHABLE_KEY=pica-supabase-publishable-key:1,STRIPE_SECRET_KEY=pica-stripe-secret-key:1,STRIPE_WEBHOOK_SECRET=pica-stripe-webhook-secret:1,STRIPE_PRICE_ID=pica-stripe-price-id:1,GEMINI_API_KEY=pica-gemini-api-key:1'
PICA_RUNTIME_SECRETS="${PICA_COMMON_SECRETS},DATABASE_URL=pica-database-url:1"
PICA_MIGRATION_SECRETS="${PICA_COMMON_SECRETS},DATABASE_URL=pica-migration-database-url:1"
# When required, append ,DATABASE_CA_CERT=pica-database-ca-cert:1 to BOTH variables.
gcloud run jobs deploy pica-migrate --project="$PICA_PROJECT_ID" --region="$PICA_REGION" \
  --image="$PICA_IMAGE_DIGEST" --service-account="$PICA_MIGRATION_SA" \
  --command=node --args=dist/src/migrate.js \
  --tasks=1 --parallelism=1 --max-retries=0 --task-timeout=300s \
  --cpu=1 --memory=512Mi --env-vars-file="$HOME/pica-release-env.yaml" \
  --set-secrets="$PICA_MIGRATION_SECRETS"
gcloud run jobs execute pica-migrate --project="$PICA_PROJECT_ID" --region="$PICA_REGION" --wait
```

Proceed only after the execution succeeds. The image works from `/app`, containing
`dist/src/migrate.js` and `migrations/001_initial.sql`. Migrations are idempotent,
but run only one release migration at a time and inspect failures before retrying.
The privileged DB user must own or have appropriate access to the app tables.
Verify RLS/revocations after migration; do not run migrations on web startup.

```bash
gcloud run deploy "$PICA_SERVICE" --project="$PICA_PROJECT_ID" --region="$PICA_REGION" \
  --image="$PICA_IMAGE_DIGEST" --service-account="$PICA_RUNTIME_SA" \
  --execution-environment=gen2 --ingress=all --default-url --allow-unauthenticated \
  --port=8080 --cpu=1 --memory=512Mi --concurrency=20 --timeout=120s \
  --min-instances=0 --max-instances=1 --max=1 \
  --startup-probe='tcpSocket.port=8080,periodSeconds=3,failureThreshold=10' \
  --liveness-probe='httpGet.path=/healthz,httpGet.port=8080,periodSeconds=30' \
  --env-vars-file="$HOME/pica-release-env.yaml" --set-secrets="$PICA_RUNTIME_SECRETS"
curl --fail --show-error --silent "${PICA_URL}/v1/config"
curl --fail --show-error --silent "${PICA_URL}/v1/config"
gcloud run services describe "$PICA_SERVICE" --project="$PICA_PROJECT_ID" --region="$PICA_REGION" --format='yaml(status.url,status.latestReadyRevisionName,status.traffic)'
```

The deploy command routes traffic to the new revision. The first release is for
test mode; evaluate a staged/no-traffic release process before later production
updates. Public invocation allows the native client and Stripe to reach routes;
account/AI requests still require app sessions, and webhooks verify signatures.
If organization policy blocks public invocation, stop and resolve the approved
ingress design. Do not weaken app authentication to work around IAM.

`/healthz` is the internal container liveness probe. Google's public frontend
[reserves some paths ending in z](https://docs.cloud.google.com/run/docs/known-issues#reserved_url_paths),
so use `/v1/config` for the external HTTP check. Neither proves provider
connectivity. Complete the live checks in
[mac/RELEASING.md](../mac/RELEASING.md#connecting-the-ai-service): first/repeat OTP,
refresh and revocation, missing-session rejection, real test checkout and webhook
entitlement, Gemini completion and usage accounting. Verify proxy IP handling,
database capacity (10 connections per instance plus revision overlap), platform
log retention, backups and restore before launch. Never submit a private script
for a smoke test; use a short explicitly authorized test prompt.
