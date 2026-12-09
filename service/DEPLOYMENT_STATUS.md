# Pica infrastructure status

Updated October 4, 2026. This records observed setup, not a completed production
release. It contains no credentials.

## October 4 Room account access and session renewal fix — verified

The installed app displayed `Too small: expected string to have >=20 characters`
when an expired account session needed renewal. The HTTP refresh route imposed
an incorrect 20-character minimum on opaque Supabase refresh tokens. It now
accepts nonempty tokens up to 8,192 characters and leaves authenticity checks to
Supabase. Invalid tokens still return 401; empty/non-string/oversized input is
rejected before provider access. Account allowlists and rate limits are unchanged.

The deployed image is
`us-east1-docker.pkg.dev/pica-510404/pica/service@sha256:d58601f5c29df1784590c468b6325da430907b54506824f2d2114a6d95b11c2e`,
from Cloud Build `312c5e2f-23f1-4a66-9bbd-6c7f3507e554`. Revision
`pica-managed-ai-00005-n5p` is ready and serves 100% of traffic. Traffic had been
pinned to revision 00004, so it was explicitly moved after image verification.
Runtime specs compare equal excluding the image: the existing service identity,
secret references, limits, and environment are preserved. `ALLOW_LIVE_STRIPE=false`,
the two approved tester emails, and `MAX_DAILY_RESERVED_CREDITS=10000` remain set.
No IAM change, credential change, or database migration was needed. The first
build submission used the default source bucket and was denied; the successful
build used the existing authorized `pica-510404-pica-build-source` bucket.

Verification completed:
- 101 authentication/API tests, service typecheck and production build passed.
- 14 focused client tests and client typecheck passed; diff whitespace check passed.
- Built image passed non-root, read-only, network-disabled container smoke checks,
  including short-token renewal through a fake provider and empty-token rejection.
- Public config returned 200 and unauthenticated account access 401. A synthetic
  invalid short token changed from the old 400 length error to provider-rejected
  401; empty token remains 400. Public `/healthz` is intercepted with a Google 404;
  the container health endpoint passed internally.
- Clicked Refresh in the user's installed Pica Settings: the real saved Gmail
  session renewed, the error disappeared, and Pica Pro still showed 10,000 credits.
  No screenplay or Room request was submitted during this check.

Room now includes a persistent **Pica account** button and an **Account settings**
action beside errors, both opening the existing native Settings window. The
updated universal arm64/x86_64 installer includes this UI and the earlier startup
Keychain fix:
`mac/.build/releases/Pica-0.1.0-20261004T205037Z-Bg6A2a/Pica.dmg`.
Apple accepted notarization `1a7cd8be-8f70-49bd-a107-983760d02021`; stapling,
ticket validation, and Gatekeeper assessment of app and DMG passed. The packaged
service origin and Room account label were checked. The installed app was not
replaced; user installation and retry of their Room request remain user checks.

## October 4 startup Keychain prompt fix

Removed the automatic managed-account refresh from `ScreenwriterApp.init`.
Opening the local editor now uses cached account display state; authenticated
refresh remains available in Settings and when a smart feature is requested.
Keychain storage and macOS authorization protections are unchanged. A saved item
may still require user authorization at its first explicit use.

All 7 managed account/stream tests and 21 session lifecycle tests passed (28 total,
zero failures/skips). A new universal Release build is packaged at
`mac/.build/releases/Pica-0.1.0-20261004T203515Z-SY8BPY/Pica.dmg`.
Apple accepted submission `0269180a-eac0-4fa5-a484-00f5590d9dd4`. Stapling,
ticket validation, and Gatekeeper assessment of both app and DMG passed.
The user's installed application was not replaced. First-launch verification on
the user's existing Keychain remains a user check.

## October 4 Mac distribution build — signed and notarized

Built the current checkout as a universal arm64/x86_64 Release app with
`PicaServiceURL=https://pica-managed-ai-587124972197.us-east1.run.app`.
App and DMG Developer ID signatures and disk-image integrity passed. Artifact:
`mac/.build/releases/Pica-0.1.0-20261004T200105Z-subscription-test/Pica.dmg`.
The release includes current uncommitted work; provenance and SHA-256 receipts
are beside the DMG. Packaging workflow fixture checks passed.

Located and authenticated the existing Keychain profile `notary` from the prior
release command. Apple accepted submission
`43a4309f-136e-4d29-aa0a-4ea8b544141e`. The ticket was stapled and validated;
Gatekeeper accepted both the DMG and staged app as Notarized Developer ID.
SHA-256 receipts were refreshed after stapling. User first-install testing
remains separate. The installed app and previous DMG are unchanged; live Stripe
billing remains disabled.

## October 4 Plus / Pro test deployment — verified

The new service is deployed as `pica-managed-ai-00004-pxd`, serving 100% of
traffic from image
`us-east1-docker.pkg.dev/pica-510404/pica/service@sha256:cf99ec87d6695ba0da37041e7209cc0f4d0ad4dd4202ce4b2239b793e0092a99`.
The three new Stripe price IDs and `MAX_DAILY_RESERVED_CREDITS=10000` are
configured. Live billing remains blocked. The user approved adding
`lucas.whelan@gmail.com` as a temporary tester alongside
`lucas@whelanpartners.com`. Revision `00004-pxd` changes only that allowlist:
the old and new revision runtime specifications matched after excluding
`TEST_ACCOUNT_EMAILS`, and 100% traffic to the new revision was verified.
The Gmail tester completed verification. Native Settings showed a card-free
1,000-credit trial. Read-only hosted audit later confirmed its start equals
Supabase email confirmation at `2026-10-04T19:31:50.753Z`, with expiry exactly
720 hours later at `2026-11-03T19:31:50.753Z`.
Existing runtime identity, six pinned secret references,
verified database client TLS, zero minimum instances, both maximum-instance
settings of one, 120-second timeout, and concurrency 20 were preserved and
read back. No additional IAM grants or secret versions were created.

The rollout temporarily restricted ingress, verified public requests were
blocked, and waited at least 120 seconds. Execution
`pica-credit-migrate-zhwzn` completed successfully: both drain samples found
zero non-idle database sessions and zero reserved requests. Migration 002
was committed only after schema and access verification. Execution
`pica-credit-preflight-mgzw9` then passed all eight tables and their access
restrictions, Supabase auth configuration, Stripe prices/read scopes, and a
bounded synthetic Gemini response. As previously observed, client-to-pooler
TLS was verified; the pooler's upstream PostgreSQL TLS flag remains false.

Execution `pica-credit-account-rpdd6` verified the existing tester's allowance
was preserved: 7 used, 9,993 remaining, 10,000 legacy limit through
`2026-11-04T18:00:54.000Z`, and no new trial. Ingress was restored only after
the new revision and its configuration passed. Public checks passed:
config 200 with exact trial/Plus/Pro/pack offers, unauthenticated account 401,
unapproved email 403, and unsigned webhook 400.

The configured native Debug build succeeded and was launched from
`mac/.build/Build/Products/Debug/Pica.app`. Its live Settings screen shows
the 30-day/1,000-credit card-free trial and the correct Plus/Pro prices and
allowances. The tester completed email-code sign-in. The native account showed
the preserved 9,993 included credits and zero purchased credits.

The native Buy credits action opened the Stripe sandbox checkout for exactly
$5 / 1,500 prepaid credits. Payment with the synthetic 4242 card succeeded;
refreshing the native account showed 1,500 purchased credits and 11,493 total,
with the included balance unchanged. Payment intent:
`pi_3UMunoAYQrxDRZdf39tz693r`. A full sandbox refund of that same payment was
then submitted and Stripe displayed Refunded. After refreshing Pica, purchased
credits returned to zero and the included/total balance remained 9,993. This
verifies the deployed credit-pack purchase and full unused-pack refund through
the native UI and webhook integration. No real money was charged or refunded;
the existing $10 legacy test subscription was not refunded or modified.
Proof screenshots: `/private/tmp/pica-pack-1500-credits.png`,
`/private/tmp/pica-pack-sandbox-refunded.png`, and
`/private/tmp/pica-pack-refunded-native-balance.png`.

Additional sandbox checks on October 4:

- Partial refund: `pi_3UMuspAYQrxDRZdf2IYytTdm` added 1,500 credits. A $1 refund
  reduced purchased credits to exactly 1,200 (300 revoked); included credits
  remained 9,993. The remaining $4 was refunded for cleanup, returning the
  purchased balance to zero. Screenshot:
  `/private/tmp/pica-pack-partial-refund-native.png`.
- Dispute: a new pack Checkout using Stripe's synthetic dispute card ending
  0259 created `pi_3UMuutAYQrxDRZdf2kOJHPoC` and
  `du_1UMuuuAYQrxDRZdfq2URqpLO`. Pica showed zero purchased credits after the
  dispute. The test dispute was accepted and Stripe displayed Dispute lost.
  Both `charge.dispute.created` and `charge.dispute.closed`, and the related
  payment/checkout deliveries, displayed HTTP 200. Replaying the closed event
  `evt_1UMuvxAYQrxDRZdfc2ewXjpg` also returned HTTP 200 and left purchased
  credits at zero. The existing included balance remained 9,993. This tests automatic pack revocation on a lost
  dispute, not manual restoration after a won dispute. Screenshot:
  `/private/tmp/pica-dispute-lost-sandbox.png`.
- A new local PostgreSQL integration test verifies distinct consecutive
  30-day renewal periods, unchanged historical usage, preserved prepaid credits,
  replay protection after new-period usage, and no premature activation of
  future grants. All 13 store integration tests and service typecheck passed.
  These accounting fixtures do not establish hosted Stripe renewal delivery.

Fresh-account and plan checks completed against the hosted service:

- Gmail native signup displayed 1,000 trial credits without a payment card.
- Native Plus checkout charged a synthetic $10 every 30 days and granted
  exactly 4,000 credits. Test subscription `sub_1UMv9pAYQrxDRZdfEdA9FlVJ`,
  customer `cus_VNgWTJ907u0xJ9`.
- The customer portal scheduled cancellation for November 3 and Pica retained
  all 4,000 included credits. That disposable Plus subscription was then
  canceled immediately through the sandbox dashboard to permit Pro testing;
  Pica returned to the original 1,000-credit trial, with its expiry unchanged.
- Native Pro checkout charged a synthetic $20 every 30 days and granted
  exactly 10,000 credits. Subscription `sub_1UMvD5AYQrxDRZdfERLaWi8A`.
- Stripe simulation advanced that Pro subscription to November 4. Invoice
  `MCE6NVVW-0003` was paid for November 3–December 3. Its `invoice.paid`
  webhook `evt_1UMvGPAYQrxDRZdfneRrn42E` delivered HTTP 200 and was replayed.
  Read-only Cloud Run execution `pica-lifecycle-audit-zqqvm` confirmed the
  canonical paid invoice, exactly two consecutive 30-day Pro grants of 10,000
  each, preserved historical periods, and the exact trial timestamps above.
  Native refresh still showed the current October 4–November 3 allowance;
  Stripe time travel does not advance Pica's real database clock.

Proof: `/private/tmp/pica-gmail-free-trial.png`,
`/private/tmp/pica-plus-4000-native.png`,
`/private/tmp/pica-plus-cancellation-preserves-period.png`,
`/private/tmp/pica-pro-10000-native.png`,
`/private/tmp/pica-pro-renewal-stripe-paid.png`.
Spent-credit refund verification used a separate unauthenticated synthetic
fixture (`cus_VNgbUXp7I0ozyN`), guarded against matching a real auth user.
The fixture bought 1,500 credits (`pi_3UMvLlAYQrxDRZdf3sxWL3iF`). Execution
`pica-lifecycle-check-qdsrv` settled exactly 100 synthetic credits through the
immutable deployed store implementation, leaving 1,400. No Gemini call was
made and no real tester allowance was spent. After a full sandbox refund,
execution `pica-lifecycle-check-58c9x` showed internal purchased credits of -100,
displayed as zero, with all 1,500 purchase credits revoked. A second sandbox
pack (`pi_3UMvOiAYQrxDRZdf2AJ82Ek8`) repaid that deficit first: successful
execution `pica-lifecycle-check-4trvr` confirmed exactly 1,400 purchased credits
internally and displayed. The dummy fixture retains that test balance as QA
evidence; it has no Supabase auth user and cannot sign in. Its jobs are unscheduled.
Proof: `/private/tmp/pica-spent-pack-refund-stripe.png` and
`/private/tmp/pica-spent-pack-repayment-ledger.png`.
The repeat renewal audit `pica-lifecycle-audit-l77pm` passed
after webhook replay, retaining exactly two Pro grants.
The installed `/Applications/Pica.app` and released/notarized DMG are unchanged.

### Preparation and permission verification

The user approved adding Prices, Invoices, Payment Intents, and Charges and
Refunds **Read** access to `Pica Cloud Run — Test`. Those four options were
selected and submitted. The user completed Stripe's SMS verification, and all
four persisted Read settings were verified by reopening the key editor.
Cloud Run execution `pica-credit-preflight-ljphb` then completed successfully:
the three prices and their exact amounts/cadence, invoice/payment-intent/charge
reads, and disabled portal plan switching all passed through the restricted key.

Saved and verified the existing sandbox webhook destination now listens to 13
events: the original five subscription/invoice events plus
`checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`payment_intent.succeeded`, `charge.refunded`, `refund.created`, `refund.updated`,
`charge.dispute.created`, and `charge.dispute.closed`. Its endpoint, signing
secret, and API version are unchanged. Screenshot:
`/private/tmp/pica-stripe-thirteen-test-events.png`.

Cloud Build `36af4373-c169-45e5-9d78-e37d7b61e181` completed with `SUCCESS`
using the reviewed 20-file archive below and existing build identity. Image:
`us-east1-docker.pkg.dev/pica-510404/pica/service@sha256:cf99ec87d6695ba0da37041e7209cc0f4d0ad4dd4202ce4b2239b793e0092a99`.
The exact image passed `container_smoke.mjs` in Cloud Shell with networking
disabled and a read-only filesystem: non-root execution, compiled entrypoints
and migrations, health/config responses, and unauthenticated account rejection.

Before cutover, the running service was read back and used `pica-managed-ai-00002-clj`
and the prior `b5d50b90…` image. Its tester allowlist and live-billing block were
verified. No ingress change, database migration, or new service deployment was
performed while Stripe verification was pending. After verification, ingress
was temporarily restricted to internal and the public config URL returned 404.
The migration job was started only after the 120-second drain interval.

Prepared `scripts/credit_migration_job.mjs` for the cutover. It defaults to a
read-only drain check, pins the exact approved test configuration and migration
hash, verifies TLS, and applies only migration 002 when explicitly enabled.
Its synthetic harness passed 12 scenarios, including busy/reserved/racing
writers, TLS, schema, DDL, and commit failures; this is not a live database run.
Before applying it, close ingress, verify the old writer has drained, then
require zero outstanding reservations and non-idle database sessions. Keep
ingress closed through migration, provider preflight, and deployment; review
state before any rollback to calendar-based writers.

## Plus / Pro implementation — October 4

The local service and Mac app now implement a card-free 1,000-credit trial for
exactly 720 hours after verified signup, Plus at $10 per 30 days / 4,000 credits,
Pro at $20 per 30 days / 10,000 credits, and a $5 / 1,500-credit prepaid pack.
Plus and Pro have identical features. Purchased credits carry over, are spent
after included credits, and remain usable after subscription cancellation.
Refunds retain internal debt when the refunded credits were already spent.

Validation: 170 service tests passed, including 12 real PostgreSQL transaction
tests against a disposable local PostgreSQL 17 database; service typecheck and
build passed. All 42 native tests passed in
`mac/.build/Logs/Test/Test-Pica-2026.10.04_11-38-27--0700.xcresult`. The native Debug
build, client typecheck/build, four source-packager tests, and diff whitespace
checks passed. These are local checks, not verification of the new Stripe
checkout flow against the deployed service.

Prepared archive: `/private/tmp/pica-plus-pro-service-review.tar.gz`, 42,751 bytes,
20 allowlisted files, SHA-256
`15fc52367383576d924edd8ffc5db4c35d7dcabccf0624fc54bc2632e36577e2`.
This archive was subsequently built and smoke-tested as recorded above; it has
now been deployed as recorded above.

Stripe sandbox products were created and their displayed prices verified:

- Pica Plus: `prod_VNffcMvECzj7De`, $10 every 30 days.
- Pica Pro: `prod_VNfgmH3PaJQG73`, $20 every 30 days.
- Pica Credit Pack: `prod_VNfg9BgJ6LCcEv`, $5 one-time.

Price IDs read from the corresponding product detail pages:
`STRIPE_PLUS_PRICE_ID=price_1UMuK8AYQrxDRZdf6bMK5bTI`,
`STRIPE_PRO_PRICE_ID=price_1UMuKnAYQrxDRZdfoGHw2fNk`,
`STRIPE_CREDIT_PACK_PRICE_ID=price_1UMuLNAYQrxDRZdfdiZ7FSmZ`.
These public identifiers are configured on revision `pica-managed-ai-00003-4kf`.

The existing monthly test product is retained for the existing test subscription.
Live Stripe account status was read: Payments and Payouts active, no outstanding
tasks. That does not activate live billing in Pica.

Completed rollout requirements and remaining release checks:

1. Completed Stripe SMS verification and confirmed the restricted test key's
   saved read scopes for Prices, Invoices, Payment Intents, and Charges.
2. Configured the new price IDs and paid/refund/dispute webhook events;
   keep `ALLOW_LIVE_STRIPE=false` and the existing tester allowlist.
3. Drained the old revision's writes before applying `002_credit_entitlements.sql`.
   Mixed old/calendar and new/credit-ledger writers are unsupported. The new
   preflight checks all eight tables, new columns, and configured price intervals.
4. Keep portal plan switching disabled. Mid-period upgrades/downgrades are not
   implemented; customers can select Plus or Pro when starting a subscription.
   Legacy subscriptions retain their existing remaining allowance through their
   current paid end, but legacy automatic renewals are not supported by the new
   grant path. Reconcile/cancel those before cutover. The sole observed test
   subscription already has cancellation scheduled for November 4.
5. Completed hosted/native sandbox checks: fresh card-free trial, Plus and Pro
   checkout/grants, cancellation retaining the paid allowance, simulated 30-day
   renewal and replay, pack purchase, full/partial refund, lost-dispute processing
   and replay, spent-pack refund debt and repayment. The latter used synthetic
   consumption through the deployed store, with no Gemini calls or real tester
   credits spent; renewal used Stripe time simulation, not 30 days of elapsed
   wall time. All checks remain sandbox-only.
6. Before public release, build and verify a new signed/notarized Mac distribution
   containing this integration. Live Stripe products/prices, restricted live
   credentials, live webhook/portal configuration and controlled payment
   verification are still a separate cutover; the existing live-billing block
   and temporary tester allowlist remain enabled.

The global guard defaults to 10,000 reserved credits per UTC day across accounts,
plus 10 requests/minute/account and two concurrent requests/account. This is a
conservative application guard, not a Google-enforced dollar spending limit.
Won-dispute credit restoration requires manual review. `/Applications/Pica.app`
and the released DMG have not been replaced by this work.

## Configured and verified

- Supabase project: `Pica` (`eyvzogflkzkndcftslgh`), AWS Ohio (`us-east-2`).
- Supabase URL: `https://eyvzogflkzkndcftslgh.supabase.co`.
- Applied `migrations/001_initial.sql` through the project's SQL Editor.
- Verified all six application tables have RLS enabled and that the `anon` and
  `authenticated` roles have no direct SELECT/INSERT/UPDATE/DELETE privileges.
- Custom SMTP is enabled and persisted: Resend, `smtp.resend.com:465`, sender
  `pica@whelanpartners.com`, display name `Pica`, minimum interval 60 seconds.
- Resend key `Pica Supabase Auth` has sending-only access restricted to
  `whelanpartners.com`. The key is stored in Supabase's SMTP configuration.
- Signup confirmation and returning-user email templates display the OTP.
- Email codes have eight digits and expire after 300 seconds. The service accepts
  provider codes of 6–10 digits; Supabase verifies the actual code.
- Google Cloud project `Pica` (`pica-510404`, number `587124972197`) was created
  under `whelanpartners.com`. A subsequent live billing check found it unlinked;
  linking the original `My Billing Account` failed with a Google billing quota
  error. The user then selected `My Billing Account 1`; linking succeeded and
  Google returned `billingEnabled: true`. Cloud Run, Cloud Build, Artifact
  Registry, and Secret Manager APIs were enabled successfully.
- Cloud Shell was authorized. The service-only archive was transferred through
  its terminal and its SHA-256 matched the locally reviewed package.
- Created private Artifact Registry repository `pica` and source bucket
  `pica-510404-pica-build-source` in `us-east1`. Verified the bucket has public
  access prevention enforced and uniform bucket-level access enabled.
- Created the three approved service accounts and scoped build permissions
  documented in `BUILD_ACCESS_REVIEW.md`. No service-account keys were created.

## Stripe test setup

- The user selected the signed-in Stripe account `Twitter`
  (`acct_1Nf9FMAYQrxDRZdf`). All work is in its test environment.
- Created `Pica AI — Test`, product `prod_VMhbz9m2HTwZEz`, with recurring price
  `price_1ULyCAAYQrxDRZdfbgzWyCbo` at USD 10/month. This is provisional test
  pricing, not an approved launch price. No subscriptions or charges were created.
- Created restricted key `Pica Cloud Run — Test` after the user's confirmation:
  Customers Write, Checkout Sessions Write, Customer Portal Write, and
  Subscriptions Read. All other permissions remain None.
- Created active test webhook `we_1ULyOKAYQrxDRZdfS1LzvggL` at
  `https://pica-managed-ai-587124972197.us-east1.run.app/v1/billing/webhook`,
  for `customer.subscription.created`, `customer.subscription.updated`,
  `customer.subscription.deleted`, `invoice.paid`, and `invoice.payment_failed`.
- The webhook uses snapshot payloads and API version `2022-11-15` (the account's
  displayed default). The backend retrieves canonical subscriptions through its
  own SDK API version before applying entitlements. Delivery remains untested.
- Saved the restricted key in `pica-stripe-secret-key` and the webhook signing
  secret in `pica-stripe-webhook-secret`, both in Secret Manager project
  `pica-510404`. Verified version `1` is Enabled with Google-managed encryption
  for both. Values were transferred directly through the provider interfaces,
  kept out of chat/source/shell commands, and cleared from temporary memory.
- Applied the six approved per-secret runtime identity grants on October 4.
  The migration identity still has no new secret access.
- Stored the non-sensitive test price ID as `pica-stripe-price-id`, version `1`,
  in the same project for the deployment's pinned configuration.

## Database and Gemini credentials

- On October 3, the user entered credentials directly into the prepared Google
  Secret Manager forms and asked to continue with saving them.
- Saved `pica-gemini-api-key`, `pica-database-url`, and
  `pica-migration-database-url` in project `pica-510404`; verified version `1`
  is Enabled for each. Secret values were not printed or written to local files.
- Both database forms contained the same password. Reserved characters were
  percent-encoded without changing the password, and the resulting URLs were
  parsed and checked for the expected host, port, and preserved password.
- The shared pooler host was verified in the project's Connect dialog as
  `aws-0-us-east-2.pooler.supabase.com`, with user
  `postgres.eyvzogflkzkndcftslgh`; runtime uses port `6543` and migrations `5432`.
- The supplied Gemini credential uses Google's newer authorization-key format.
  The current provider sends keys through `x-goog-api-key`, as documented by
  Google's current API-key guide. API authentication passed the October 4 preflight.
- Stored the Supabase publishable key as `pica-supabase-publishable-key`, version
  `1`, and verified it is Enabled. No privileged Supabase API key was used.
- On October 4, verified database login, TLS from Cloud Run to the Supabase
  pooler, schema permissions, runtime secret access, and one synthetic Gemini
  response through the configured model.

## Earlier cloud build verification

[Build 29d88e55-6d48-4f7c-a978-8699ca45ea23](https://console.cloud.google.com/cloud-build/builds;region=us-east1/29d88e55-6d48-4f7c-a978-8699ca45ea23?project=pica-510404)
completed with `SUCCESS` using `pica-build@pica-510404.iam.gserviceaccount.com`
and a 600-second timeout. The build uploaded only the reviewed 18-file service
source package and pushed this immutable release image:

```text
us-east1-docker.pkg.dev/pica-510404/pica/service@sha256:e602a0601c50c286fb0289578adb41ee1bdd228da3aa1ddb0a855d8e47a1c4b7
```

Pulled that exact registry digest and ran `scripts/container_smoke.mjs` against
it in Cloud Shell. The isolated checks passed with networking disabled and a
read-only filesystem: non-root execution, expected compiled files and migration,
HTTP health/config responses, and rejection of unauthenticated account requests.
This validates the image, not live database, authentication, billing, or Gemini
connectivity. No Cloud Run service was deployed at that earlier stage.

The first build's output logging was not verified: the Cloud Build UI
and `gcloud builds log` did not return step output for this build. Cloud Logging
returned build audit entries, and the approved log-writer grant was applied, but
this does not prove that build stdout was delivered. The successful build status,
registry digest, downloaded image, and smoke result were verified independently.
The updated build recorded below resolves this logging check: Cloud Logging
returned build stdout with layer pushes, the matching registry digest, and DONE.

## Current test release preparation

The service typecheck, build, and 132 tests passed; two database integration tests
were skipped because `TEST_DATABASE_URL` was not supplied. All four release
packager tests passed.

The current service accepts restricted Stripe server keys and blocks both
`sk_live_` and `rk_live_` credentials unless live billing is explicitly enabled.
Production test billing requires a nonempty `TEST_ACCOUNT_EMAILS` allowlist.
OTP, session, account, billing and AI routes enforce the approved tester list,
including requests with sessions obtained directly from Supabase. Startup and
migration failures now emit fixed messages without raw database URL errors.

The current 18-file source archive is
`/private/tmp/pica-service-release-test-access.tar.gz` (37,081 bytes). Its verified
SHA-256 is `3b58d1665e85f8dbab36473f58aa9a062418c06b7445609b3763e009c74c576e`.
[Build bad17d2b-a0e8-45af-9d32-d42004c4415d](https://console.cloud.google.com/cloud-build/builds;region=us-east1/bad17d2b-a0e8-45af-9d32-d42004c4415d?project=pica-510404)
succeeded using the scoped build identity and a 600-second timeout. Its immutable
image is:

```text
us-east1-docker.pkg.dev/pica-510404/pica/service@sha256:31960cc3f22174e71aa9b22d2054a2b5d53f04c0e49d4e3f890f35dc4f9a6354
```

On October 4, pulled this exact registry digest and passed the isolated container
smoke check: non-root execution, compiled entrypoints and migration present,
HTTP health/config responses, and rejection of unauthenticated account requests.
The check ran with networking disabled and a read-only filesystem.

Earlier images, including `f577422bf778e3b3d3ba4129717bfb09af3d0c47eba305b319ccdc3a5618c5db`,
predate the tester allowlist and must not be deployed as the current test release.
Temporary source archives are not durable release storage; regenerate the package
and record a new checksum if source inputs change.

Prepared and independently reviewed `scripts/provider_preflight.mjs` and
`scripts/deploy_test.sh`. Both syntax checks passed. The preflight verifies
PostgreSQL TLS and read-only schema permissions, Supabase Auth settings, restricted
Stripe test access, and a bounded synthetic Gemini response. Deployment stops if
any preflight stage fails. Credentials are injected from Secret Manager; logs use
fixed stage labels. No screenplay is sent.

The deploy script pins the image digest and secret versions, restricts account
access to `lucas@whelanpartners.com`, disables live Stripe billing, and caps the
service at one instance with zero minimum instances. Preflight execution began
on October 4 and passed before public service deployment.
The existing schema is already applied, so no redundant migration is planned.

## Live restricted test backend

The exact scoped request is recorded in `DEPLOY_ACCESS_REVIEW.md`: access to six
named runtime secrets, a one-off preflight job, public invocation of the gated
test service, one sign-in email to the approved tester, and up to $0.05 of synthetic
Gemini checks. The user approved this scope on October 4 with “Okay go ahead.”
Google reauthentication and Cloud Shell authorization completed on October 4.
The approved deployment script applied the six runtime secret grants and created
`pica-preflight` with zero retries. Initial checks identified a missing Supabase
CA in the container trust configuration. Downloaded the public certificate from
Supabase Database Settings, verified its validity and SHA-256
`700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7`, and supplied
it as nonsecret `DATABASE_CA_CERT`. TLS verification remains enabled.

Database login then succeeded. The original TLS probe incorrectly expected
`pg_stat_ssl` behind Supavisor to report the client connection. It instead reports
the pooler-to-Postgres leg. Corrected the check to require an encrypted, authorized
actual Node TLS socket, retaining the backend TLS flag as separate diagnostic
information. An independent source review confirmed this distinction. The
observed backend leg reported TLS disabled; protection of the provider-internal
network path is not established by this test. Do not claim end-to-end TLS.

Execution `pica-preflight-6tx4j` passed all stages: configuration, actual client
TLS, schema permissions, Supabase Auth settings, restricted Stripe test reads,
and one synthetic Gemini generation. Earlier failed runs stopped before Gemini.
The response used only the approved synthetic READY prompt, never a screenplay.

Deployed `pica-managed-ai`, revision `pica-managed-ai-00001-kzf`, serving 100% of
traffic at `https://pica-managed-ai-587124972197.us-east1.run.app`. The image is the
current immutable digest recorded above. Public invocation is enabled; account
and AI access remain authenticated and restricted to the tester email. Service
and revision maximum instance counts are both set to one, with zero minimum.

Live HTTP checks passed: configuration 200, unauthenticated account 401,
unapproved email 403, and unsigned webhook 400. `/healthz` is an internal probe;
Google's frontend reserves some paths ending in z and returned its own 404 for
that public path. External verification uses `/v1/config` instead.

Requested exactly one sign-in email through the deployed API. Supabase returned
HTTP 200 and the service returned `sent: true`. The user confirmed receipt on
October 4, but the message landed in spam. Login remains unverified; no inbox was
read. Resend shows SPF and DKIM verified. A public DNS check initially found no
DMARC TXT record at `_dmarc.whelanpartners.com`. After the user authorized the fix,
added `v=DMARC1; p=none;` in Squarespace on October 4 with a four-hour TTL. Verified
the saved record in Squarespace and its publication through the authoritative
nameserver and Cloudflare public DNS. This is a non-enforcing policy, without
aggregate-report destinations. Inbox placement after the change is not yet tested.
The apparent duplicate DKIM value came from different DNS names (`send` and
`resend._domainkey`), not duplicate keys at the same selector; no DKIM change was
needed. Existing mail and website records were preserved.

## Mac integration verification — October 4

Built the current checkout with `PICA_SERVICE_URL` set to the deployed HTTPS
origin. Verified the Release app's `PicaServiceURL` plist value and its Developer
ID code signature with `codesign --verify --deep --strict`. This is a local test
build at `mac/.build/Build/Products/Release/Pica.app`, not a newly notarized DMG;
the installed `/Applications/Pica.app` was not replaced.

Client typecheck, production web build, and 245 tests passed. Service typecheck
and 132 tests passed (two disposable-database tests remain skipped). Xcode's
native test result initially recorded 29 passed. Fixed recovery from explicitly
rejected sessions: only a service `401/unauthorized` clears the matching current
session/cache; transient failures preserve credentials and late failures cannot
clear a replacement or rotated session. All 35 native tests then passed, with
zero failed or skipped, including six new recovery tests. Rebuilt and relaunched
the connected Release app with this fix.

The new Release app launched, exposed the Pica AI subscription settings, and
successfully requested a fresh code for the approved tester through the live
backend. The user subsequently completed email-code sign-in in the patched app.
The user confirmed the new email still landed in spam after the DMARC addition
and intends to mark the sender safe; broader inbox delivery remains unverified.

## Completed live test journey — October 4

- The Mac app displayed the approved email and no active subscription after
  sign-in. Checkout opened from Pica in Stripe's visibly labeled Sandbox.
- Completed the provisional USD 10/month test checkout using Stripe's documented
  test card ending 4242 and synthetic billing details. Disabled the optional Link
  save-information option. No real card or real-money charge was used.
- Checkout returned to `/billing/complete`. Refreshing Pica showed Active and
  10,000 test credits. Stripe reported two delivered events, zero failures, for
  the initial checkout. Event deliveries subsequently showed HTTP 200 for
  `customer.subscription.created`, `invoice.paid`, and the cancellation's
  `customer.subscription.updated`; the backend grants access from signed state.
- Imported only `/private/tmp/pica-subscription-test.fountain`, a synthetic
  44-word screenplay. Approved its cloud-consent dialog, asked about Maya's
  immediate goal, and received a completed Gemini answer in Writers' Room.
  Pica also generated its conversation title/summary. Account usage then showed
  9,993 of 10,000 credits remaining.
- Opened Manage subscription from Pica. Stripe's test portal displayed
  `sub_1UMtiWAYQrxDRZdf13r74b6g`. Completed period-end cancellation; the portal
  states service ends November 4, 2026. It remains active until that date; this
  is not evidence of immediate canceled-entitlement enforcement.
- Saved the test workspace, quit/reopened Pica, and verified the saved sign-in
  and usage appeared again. Then signed out and verified the sign-in form.
- While signed out, reopened the saved workspace, edited the synthetic scene,
  saved it, and exported Final Draft. Parsed the output XML and checked both
  saved files contain the edit. Paths: `/private/tmp/Pica Subscription Test.pica`
  and `/private/tmp/pica_subscription_test_draft_1.fdx`.
- Rebuilt the Mac app with billing-conflict recovery and verified its signature.
  Reopened it and confirmed sign-out persisted. The app is left signed out.

Billing recovery now falls back to the portal only for checkout's exact
`409/subscription_exists` response, retaining account-generation guards and
the Stripe HTTPS URL allowlist. The 25 focused native managed-AI tests passed
after this change (the earlier full suite had 35 passing tests). Service
typecheck/build and 133 tests passed, with two database tests still skipped.
The public root landing page fix is deployed as recorded below.

## Billing return-page deployment — October 4

Packaged the reviewed 18-file service archive
`/private/tmp/pica-service-billing-return.tar.gz` (37,138 bytes), SHA-256
`cee90d8f993410f699715273dd725d49baf1ac8f6c1fbd6a318178e05eb36931`.
Cloud Build `e03d5199-3f82-4bf6-8a6b-da822f82cfe7` succeeded with the existing
scoped build identity. Current immutable image:

```text
us-east1-docker.pkg.dev/pica-510404/pica/service@sha256:b5d50b90b5bf7c4a6853e9eba219f828d92e2e013d27e748ad65c2e2a28a9eb8
```

Pulled that exact image and passed the non-root, read-only, network-disabled
container smoke test, including the new root landing page. Updated only the
existing service image; revision `pica-managed-ai-00002-clj` serves 100% of
traffic. Verified after deployment: test Stripe remains disabled for live
payments, the tester allowlist remains in force, and both instance maxima remain
one. HTTP checks passed for the root landing page (200), config (200), missing
account authentication (401), unapproved email (403), and unsigned webhook (400).
Followed the actual Stripe portal return link and verified it now displays
"Return to Pica and choose Refresh" instead of a missing-route response.

## Still pending

- Improve and retest inbox placement. Verify a live expired-token refresh,
  incorrect/expired email codes, exhausted allowance, and access removal when a
  subscription actually reaches its end. These have not been verified by the
  successful happy-path journey or local fixture tests.
- Package and verify the Mac application against this backend. The existing
  notarized DMG and installed application were not replaced.
- Before a customer launch, settle pricing/allowance and review the reported
  provider-internal database TLS observation. Live Stripe remains disabled.
- Exercise the new delayed-webhook billing recovery against live test providers;
  the exact checkout-conflict fallback is currently verified with local fixtures.

The user approved up to $20 for initial Google Cloud build/Cloud Run setup,
separate from Supabase and Gemini charges, plus $0.05 for synthetic Gemini tests.
These are authorization limits, not provider-enforced spending caps. The backend
is deployed for one tester; this is not a completed customer launch.
