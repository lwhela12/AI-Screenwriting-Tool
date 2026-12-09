# Pica subscription service

This directory contains the subscription, authentication, quota, and Gemini gateway used by Pica's optional managed AI mode. It is a strict TypeScript Node 22 service with a portable OCI container. It stores account, subscription, quota, and request-ledger metadata. It does **not** store prompts, screenplay text, model output, or raw Stripe webhook bodies, and application request logging is disabled. Supabase Auth manages users and sessions in its own auth schema. Protect the database credentials and backups as account-security data.

The product offers are Pica Plus ($10 per 30 days, 4,000 credits) and Pica Pro ($20 per 30 days, 10,000 credits), with identical smart features. New verified accounts receive a card-free 30-day trial with 1,000 credits (configurable via `TRIAL_CREDITS`); it never converts into an automatic charge. When `BETA_PRO_MODE=true`, paid Stripe checkout is disabled and verified accounts receive rolling 30-day card-free Beta Pro periods of `TRIAL_CREDITS` (default 10,000 credits). An optional $5 credit pack adds 1,500 purchased credits when paid offers are enabled. Environment price IDs remain placeholders until configured in Stripe. See `DEPLOYMENT_STATUS.md` for the deployed version; local implementation is not evidence of live checkout availability. Prefer a restricted test key (`rk_test_...`) for the service; a standard test key (`sk_test_...`) is also accepted. Keep `ALLOW_LIVE_STRIPE=false` until the price and allowance have been approved; startup rejects both standard and restricted live keys (`sk_live_...` and `rk_live_...`) unless that flag is deliberately changed.

Production deployments using Stripe test keys must set `TEST_ACCOUNT_EMAILS` to a nonempty comma-separated list of approved testers' exact email addresses. Addresses are trimmed, lowercased and validated; wildcards and empty entries are rejected. Test subscriptions still consume real Gemini resources, so this restriction applies before email-code delivery/verification, after refresh, and to provider-verified identities on every account, checkout, portal and AI request, including sessions obtained directly from Supabase. Denials do not reveal the configured addresses. Live billing is unrestricted by email when this setting is absent; an explicit list still restricts live billing. Logout and signature-verified Stripe webhooks remain available.

Startup and migration failures log fixed messages without raw exceptions or configuration values. Investigate connectivity and configuration with checks that avoid printing credentials.

## Local setup

Requirements are Node 22+, npm, and PostgreSQL. Run these commands from `service/`. Copy `.env.example` to `.env`, replace every placeholder, then:

```sh
npm ci
npm run migrate
npm run dev
```

The migrations enable row-level security and revoke direct table access from public, `anon`, and `authenticated` roles when those roles exist. The service's database role must own the tables or otherwise have explicit server-side access. Do not put the privileged database URL in the Pica app.

Run the checks with:

```sh
npm run typecheck
npm test
npm run build
```

Set `TEST_DATABASE_URL` to a disposable PostgreSQL database to enable the real transaction tests. They verify concurrent quota reservations and durable webhook handling. Auth tests use mocked Supabase responses; they do not establish live provider behavior or email delivery. Never point this variable at a production database.

## Supabase database and email-code sign-in

The launch architecture is **Cloud Run API + Supabase PostgreSQL and Auth + Resend email delivery + Stripe + Gemini**. Supabase owns the authentication service; no Better Auth server, custom auth tables, or Railway database is needed. Pica keeps its email-code flow and calls the same `/v1/auth/*` routes.

### Database and provider configuration

Create a dedicated Pica project in Supabase, in a region close to Cloud Run. Enable suitable backups and test a restore before launch. Copy the project URL and publishable key into `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. User sign-in does not need a Supabase secret/service-role key.

For the Cloud Run service, copy the shared transaction-pooler connection string from the project's **Connect** dialog into `DATABASE_URL`; this supports IPv4 and limits pressure on database connections as instances scale. The gateway uses node-postgres without named prepared statements, and its advisory locks are transaction-scoped. For migrations, supply a direct connection (if reachable) or the session-pooler URL to the migration process instead. Keep the privileged database password in Secret Manager and out of the Mac app. Check database/pooler capacity before increasing Cloud Run instances: the current local pool allows 10 connections per instance and the template caps instances at 5, with additional connections possible during revision overlap.

Keep `DATABASE_SSL=true` in production. Remove `sslmode`, `sslrootcert`, and other SSL query parameters from the connection URL: this service configures TLS itself and rejects URL overrides. If the endpoint requires the project's root certificate, obtain it from Supabase's Database settings and set its PEM as `DATABASE_CA_CERT` (literal newlines or escaped `\n` work). Add that secret reference to the Cloud Run template when needed. Certificate chain and hostname verification stay enabled. Verify connectivity against the actual project before deploying.

Apply the numbered application migration with `npm run migrate` from this directory. For a built container with environment variables already supplied, run `node dist/src/migrate.js` as a separate release job before starting the new revision. Do not run migrations from every web instance. The migration creates only Pica's application tables; Supabase manages its `auth` schema. Keep the application tables inaccessible to `anon` and `authenticated`; only the backend's privileged database connection should read or write subscription and quota records.

### Resend delivery

Use the existing Resend subscription as Supabase Auth's **custom SMTP provider**. In Supabase's Authentication email/SMTP settings, configure:

| Setting | Value |
| --- | --- |
| Host | `smtp.resend.com` |
| Port | `465` |
| Username | `resend` |
| Password | A Resend API key authorized for the sending domain |
| Sender address | An address on the verified Resend domain |
| Sender name | `Pica` |

Store the Resend credential in Supabase's SMTP settings, not in the Mac app or Cloud Run environment. Supabase's default mail sender is intended for testing, so configure custom delivery before testing customer sign-in. Review both Supabase Auth sending limits and the Resend plan's quotas. Observed hosted configuration and email-delivery results are recorded in `DEPLOYMENT_STATUS.md`; local tests do not establish inbox delivery.

### Codes, sessions, and launch verification

Enable email authentication and retain email confirmation. Configure the Magic Link email template to display `{{ .Token }}` as a code, rather than a link; verify the new-user confirmation template also supplies the code. Set the email OTP expiry to **300 seconds** and keep the hosted project's **8-digit** code length. The adapter accepts 6–10 digit codes for compatibility with Supabase configurations; Supabase verifies the issued code. Codes and expiry are managed by Supabase, not by Pica's application database. Test both first-time registration and repeat sign-in to ensure the correct template is used.

Supabase returns an access token and a separate refresh token. Pica stores them in Keychain and saves the replacement pair after refresh. The gateway validates authenticated requests with Supabase's user endpoint rather than accepting a locally decoded token. Logout targets the current session, so another device remains signed in. Signature-only JWT consumers can still accept an issued access token until its expiry; the gateway's online identity check is intended to detect revoked sessions. Validate expired, revoked, and refreshed sessions against the hosted project before launch.

Pica applies database-backed email/IP rate limits to its auth routes. Supabase Auth is also directly reachable, so configure its own abuse/rate-limit controls; Pica's limits do not replace them. Auth responses carry `Cache-Control: no-store`, and `GET /v1/config` publishes only the sign-in method. `TRUST_PROXY_HOPS` controls which proxy may supply the client IP: use `0` locally and verify the deployment topology before using the template's value of `1`.

Before shipping, verify Resend delivery to a test account, first and repeat sign-in, incorrect/expired codes, token refresh, sign-out revocation, Stripe test checkout/webhooks, and the configured Gemini request. Use the complete checklist in [`mac/RELEASING.md`](../mac/RELEASING.md#connecting-the-ai-service). Local tests do not replace these live checks.

References: [Supabase database connections](https://supabase.com/docs/guides/database/connecting-to-postgres), [email OTP](https://supabase.com/docs/guides/auth/auth-email-passwordless), [session validation](https://supabase.com/docs/guides/auth/server-side/advanced-guide), [Resend with Supabase SMTP](https://resend.com/docs/send-with-supabase-smtp), [Supabase custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp).

## Stripe

Create separate test-mode Prices for Plus and Pro using `recurring.interval=day` and `recurring.interval_count=30`, and set `STRIPE_PLUS_PRICE_ID` and `STRIPE_PRO_PRICE_ID`. Create the optional credit pack as a one-time Price and set `STRIPE_CREDIT_PACK_PRICE_ID`. Keep `STRIPE_PRICE_ID` and `MONTHLY_CREDIT_LIMIT` only for grandfathered subscriptions; do not relabel an existing calendar-month Price as a 30-day offer. Unconfigured offers are omitted from the client catalog. Register `POST /v1/billing/webhook` for subscription and invoice events, plus `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `payment_intent.succeeded`, and relevant charge/refund/dispute events for purchased-credit reconciliation. Validate the complete event list against test deliveries before enabling credit-pack checkout. The handler verifies the signature against the exact raw bytes, resolves the subscription, fetches its canonical current state from Stripe, and serializes fetch plus write with a PostgreSQL advisory lock. Event IDs are durably deduplicated and older events cannot replace newer state.

Create a dedicated restricted test key for Pica. Based on the Stripe calls in `src/billing.ts`, grant **Customers: Write**, **Checkout Sessions: Write**, **Subscriptions: Read**, **Prices: Read**, **Invoices: Read**, **Payment Intents: Read**, **Charges: Read**, and **Billing Portal: Write** for the new plan and credit-pack implementation. The currently deployed restricted key predates the added read permissions; review and verify the expanded scope before rollout. Leave every other resource at **None** and do not grant Connect access. Webhook signature verification uses `STRIPE_WEBHOOK_SECRET` locally and does not require API-key permission. Stripe supports restricted keys in its server-side API and SDK authentication; verify the complete test checkout, portal, and webhook flow after creating the key because the Dashboard permission labels can change. See [Stripe API keys](https://docs.stripe.com/keys) and the [Stripe API authentication reference](https://docs.stripe.com/api/authentication).

Checkout customer creation uses a stable user-scoped Stripe idempotency key and persists the customer mapping under a database lock before a Checkout Session is created. The entire Checkout Session lookup/creation path is serialized per Pica user across service instances. Before checkout, the service queries Stripe directly and rejects any nonterminal subscription, including payment-problem states that may not have reached the webhook yet. An open session is reused only when its Pica identity and Price match. Accounts with current paid entitlement are also directed away from creating a second checkout. Redirects only show a return-to-Pica message; they never grant entitlement. Managed features require a valid trial, a confirmed paid subscription period, or a positive purchased-credit balance. A trial is not a paid subscription and does not prevent subscribing. A purchase starts a paid period immediately; it does not add another free trial. Renewals must be verified against a paid invoice covering the configured price and period before granting credits. This release supports choosing Plus or Pro at subscription creation; it does not implement mid-period upgrades or downgrades. Keep plan switching disabled in the Stripe portal. A same-period price change cannot reset usage or grant an extra allowance. A future plan-switch workflow must coordinate its charge and credit proration; do not enable portal upgrades independently.

`POST /v1/auth/logout` is best effort and always returns 204, allowing Pica to clear its local Keychain session even when the access token has already expired.

## Quotas and privacy

New subscription allowances follow the paid Stripe period. Unless `BETA_PRO_MODE=true` is enabled (which grants rolling 30-day card-free periods of `TRIAL_CREDITS`, default 10,000), the one-time trial expires 30 days after verified signup or stops when its allowance is exhausted. `GET /v1/account` distinguishes included credits from purchased credits and returns the applicable expiry/reset date. Included credits expire without rollover; purchased credits are retained across renewal and cancellation, and included credits are spent first. Existing calendar-month usage and outstanding reservations must be preserved by migration; never reset production usage to enable the new schema. One credit is 100 weighted tokens: uncached input is weighted 0.25, cached input 0.05, and output and thinking tokens 1.0. Before Gemini is contacted, the service reserves a conservative maximum derived from UTF-8 input bytes (up to 600,000 context characters within a 2 MB request limit), a per-message protocol-wrapper ceiling, and configured output and thinking ceilings. Successful responses reconcile to Gemini's reported usage. Upstream connection or HTTP rejections before streaming cancel the reservation with zero credits charged; non-`STOP` completions that include valid `usageMetadata` reconcile actual tokens consumed while still omitting `done`; missing usage, client disconnects, and unknown mid-stream failures never produce a terminal `done` and retain their conservative reservation to prevent unlimited retry abuse. An unexpected reported overage is charged without clamping.

Requests are limited to 10 per minute and two concurrent operations per account. Failed operations release their concurrency slot; crashed workers have a bounded lease. `MAX_DAILY_RESERVED_CREDITS` (default 100,000) is a shared UTC-day credit ceiling across accounts and instances counting settled charges plus active/unsettled reservations. This is an adjustable early-launch safeguard, not a dollar cap enforced by Google. Review capacity before broader rollout.

Purchased credits are granted from canonical paid Stripe state, never from the browser return page. Replayed notifications do not duplicate a purchase. Refunds remove the associated credits; if already spent, the negative internal balance is retained and offset against future purchases. Reversed disputes currently require operator review rather than automatic regrant.

Gemini receives the text included in a request after the user chooses managed AI in Pica. The API key is sent in the `x-goog-api-key` header, never the URL. Gemini 3.8 accepts `thinkingBudget` for backward compatibility; `MAX_THINKING_TOKENS` supplies the bounded request value used by the quota reservation. The service aborts upstream work on disconnect and after `GEMINI_TIMEOUT_MS`. Operators must review Google's current data terms and retention controls before launch.

## API

The native client contract is:

- `GET /healthz` (internal container probe; use `/v1/config` for public Cloud Run checks)
- `GET /v1/config`
- `POST /v1/auth/code`, `/v1/auth/verify`, `/v1/auth/refresh`, `/v1/auth/logout`
- `GET /v1/account`
- `POST /v1/billing/checkout` (`{ "plan": "plus" | "pro" }`), `/v1/billing/portal`, `/v1/billing/webhook`
- `POST /v1/billing/credits/checkout` (`{ "pack": "credits-1500" }`)
- `POST /v1/ai/respond`

The account response adds trial dates, `subscription.plan` and `subscription.isPaid`, `usage.purchasedRemaining` and `usage.totalRemaining`, and configured `offers`. The native app treats absent new fields as a legacy response. The public config exposes available offers without secret price IDs.

AI responses use server-sent events. A successful stream ends with `data: {"type":"done",...}`. Clients must discard partial output unless that event arrives. Normal HTTP failures use `{ "error": { "code": "...", "message": "..." } }` with user-safe messages.

## Cloud Run deployment

`cloudrun.service.yaml` is a reviewable deployment template; it does not create or deploy anything. Replace the project, region, tag, service account, and public domain. Create each named Secret Manager secret, grant only the runtime service account Secret Accessor on those secrets, build the container, then apply the YAML with your normal release process. Because native clients and Stripe must reach the service, configure Cloud Run for public invocation (or put an equivalent authenticated gateway in front) and protect it with the database rate limits plus platform abuse controls. The 120-second platform timeout exceeds the 90-second Gemini deadline, concurrency is bounded at 20, max instances at 5, and startup/liveness probes are included. Configure Stripe's webhook only after the stable HTTPS domain exists.

Cloud Run's request metadata logs may include route, status, latency, and IP even though the application logger is off; configure platform log retention appropriately. Prompt and response bodies are not included by this service.

Allow public invocation of the Cloud Run service so the Mac app, email sign-in endpoints, and Stripe webhooks can reach it; `ingress: all` alone does not grant invocation. Configure the service's `roles/run.invoker` binding for `allUsers` through your deployment process. Account and AI endpoints still require the application's valid Pica session bearer token, and webhooks require a valid Stripe signature. Verify these checks from outside Google Cloud before publishing a configured Mac build.

For AWS, use the same image on ECS/Fargate behind an Application Load Balancer and give the task role access only to named Secrets Manager secrets. The service can continue using Supabase PostgreSQL and Auth; hosting the gateway on AWS does not require moving those services. Set the ALB idle timeout above the Gemini deadline and keep task count/concurrency bounded. App Runner's request-duration constraints make it a poor fit for long SSE responses, so it is not the recommended AWS target. No AWS resources are created by this repository.

## Dependency installation

Run `npm ci` using the checked-in lockfile. The Supabase Auth adapter uses bounded, stateless HTTPS requests; no local authentication engine or SMTP library is needed in the container.
