# Initial test deployment access

Prepared October 3, 2026. The user approved this scope on October 4, 2026
with “Okay go ahead” after the deployment scope and Mac/backend distinction
were explained. The six runtime secret grants were applied October 4; public
service invocation was enabled only after provider checks passed. The restricted
test backend was deployed on October 4.

Project: `pica-510404`. Region: `us-east1`.

## Service identity

Grant `roles/secretmanager.secretAccessor` individually on the following secrets
to `pica-managed-ai@pica-510404.iam.gserviceaccount.com`:

- `pica-database-url`
- `pica-supabase-publishable-key`
- `pica-stripe-secret-key`
- `pica-stripe-webhook-secret`
- `pica-stripe-price-id`
- `pica-gemini-api-key`

Deployments pin version `1` of each secret. No project-wide secret grant, no
downloaded service-account key, no access to `pica-migration-database-url`, and no
provider-key grants to the build or migration identities are included.

The same runtime identity will execute the one-off `pica-preflight` Cloud Run job.
It checks PostgreSQL TLS and existing schema permissions using read-only SQL,
Supabase Auth settings, Stripe test API access, and one synthetic Gemini request.
The checked script is `scripts/provider_preflight.mjs`; it prints fixed outcome
labels rather than provider payloads/errors. No screenplay is used.

## Public endpoint and test access

After successful checks, permit public invocation of only `pica-managed-ai` so
the Mac client and Stripe can reach:

`https://pica-managed-ai-587124972197.us-east1.run.app`

Account, checkout, portal and AI routes require Supabase authentication and a
server-side email allowlist containing only `lucas@whelanpartners.com`. OTP
requests and verification are gated too. Stripe webhook requests must pass the
existing signature check. Health/config and billing return pages are public.
The deployment must fail closed if production test billing lacks an allowlist.

Use 1 CPU, 512 MiB memory, zero minimum instances, one maximum instance, and
request-based billing. Stripe remains test-only. Existing $20 GCP setup approval
applies; it is not a provider-enforced spending cap.

## Test communications and inference

- Send one Pica sign-in-code email to `lucas@whelanpartners.com` via the configured
  Supabase/Resend flow. Do not read the user's inbox without further instruction.
- Run the synthetic Gemini prompt `Reply exactly READY.` with at most 512 output
  tokens and a 128-token thinking budget. Request a separate $0.05 maximum Gemini
  test allowance; repeat only to resolve a diagnosed failure within that allowance.
- No real Stripe charge, live subscription, or customer launch is included.
