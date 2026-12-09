// Run via stdin/eval from /app in the existing immutable service image.
// The deploy caller MUST independently read back the job's exact image digest;
// PICA_QA_IMAGE_DIGEST is an operator attestation, not runtime image discovery.
// This bypasses public authentication ONLY for one synthetic accounting fixture.
// It does not prove native signup, native checkout, or actual Gemini consumption.
// No schema, allowlist, clock, real tester, or existing subscription is changed.
// Required: PICA_QA_MODE, PICA_QA_IMAGE_DIGEST, PICA_QA_CUSTOMER_ID.
// Modes: init, show, settleSyntheticUsage, createCreditCheckout.
// First create a SANDBOX customer through the approved operator workflow:
// email=pica-lifecycle-20261004@example.test
// metadata pica_qa_fixture=pica-lifecycle-20261004
// metadata pica_user_id=23f04f49-b0ed-4b53-a190-6c392d338241
// A Stripe test clock, if wanted, must be attached when that customer is created.
// Complete pack/refund checks BEFORE a currently active paid subscription exists.
import assert from "node:assert/strict";
import Stripe from "stripe";
import { loadConfig } from "./dist/src/config.js";
import { catalogFromConfig } from "./dist/src/plans.js";
import { PostgresUsageStore } from "./dist/src/store.js";
import { StripeBillingProvider } from "./dist/src/billing.js";

const fixture = {
  subject: "23f04f49-b0ed-4b53-a190-6c392d338241",
  email: "pica-lifecycle-20261004@example.test",
  label: "pica-lifecycle-20261004",
  requestId: "fbbfb58a-2b9b-43ca-af5c-d4558fd13903",
};
const expectedImage = "sha256:cf99ec87d6695ba0da37041e7209cc0f4d0ad4dd4202ce4b2239b793e0092a99";
let stage = "configuration", store, guard;
const deadline = setTimeout(() => {
  console.error("PICA_LIFECYCLE_FAIL deadline_unknown_outcome_inspect_before_retry");
  process.exit(1);
}, 90000);

/** Only fixed labels and explicitly selected non-secret accounting fields are logged. */
function report(label, data) {
  console.log(`PICA_LIFECYCLE_${label} ${JSON.stringify(data)}`);
}

try {
  const mode = process.env.PICA_QA_MODE;
  assert.ok(["init", "show", "settleSyntheticUsage", "createCreditCheckout"].includes(mode));
  assert.equal(process.env.PICA_QA_IMAGE_DIGEST, expectedImage);
  const customerId = process.env.PICA_QA_CUSTOMER_ID;
  assert.match(customerId ?? "", /^cus_[A-Za-z0-9]{8,64}$/);
  const config = loadConfig(process.env);
  assert.equal(process.env.ALLOW_LIVE_STRIPE, "false");
  assert.equal(config.ALLOW_LIVE_STRIPE, false);
  assert.equal(config.NODE_ENV, "production");
  assert.equal(config.DATABASE_SSL, true);
  assert.ok(config.DATABASE_CA_CERT);
  assert.match(config.STRIPE_SECRET_KEY, /^(?:sk|rk)_test_/);
  assert.equal(config.PUBLIC_BASE_URL, "https://pica-managed-ai-587124972197.us-east1.run.app");
  assert.equal(config.SUPABASE_URL, "https://eyvzogflkzkndcftslgh.supabase.co");
  assert.deepEqual([...config.TEST_ACCOUNT_EMAILS].sort(), ["lucas.whelan@gmail.com", "lucas@whelanpartners.com"]);
  assert.equal(config.STRIPE_PLUS_PRICE_ID, "price_1UMuK8AYQrxDRZdf6bMK5bTI");
  assert.equal(config.STRIPE_PRO_PRICE_ID, "price_1UMuKnAYQrxDRZdfoGHw2fNk");
  assert.equal(config.STRIPE_CREDIT_PACK_PRICE_ID, "price_1UMuLNAYQrxDRZdfdiZ7FSmZ");
  assert.equal(config.STRIPE_PRICE_ID, "price_1ULyCAAYQrxDRZdfbgzWyCbo");
  assert.equal(config.MONTHLY_CREDIT_LIMIT, 10000);
  assert.equal(config.MAX_DAILY_RESERVED_CREDITS, 10000);
  const database = new URL(config.DATABASE_URL);
  assert.equal(database.hostname, "aws-0-us-east-2.pooler.supabase.com");
  assert.equal(decodeURIComponent(database.username), "postgres.eyvzogflkzkndcftslgh");
  assert.equal(database.port, "6543");
  assert.equal(database.pathname, "/postgres");
  assert.equal(database.search, "");
  assert.equal(database.hash, "");
  assert.ok(database.password);
  const catalog = catalogFromConfig(config);
  const stripe = new Stripe(config.STRIPE_SECRET_KEY, { timeout: 15000, maxNetworkRetries: 0 });
  stage = "sandbox_customer_verification";
  const customer = await stripe.customers.retrieve(customerId);
  assert.equal(customer.deleted, undefined);
  assert.equal(customer.livemode, false);
  assert.equal(customer.email, fixture.email);
  assert.equal(customer.metadata.pica_qa_fixture, fixture.label);
  assert.equal(customer.metadata.pica_user_id, fixture.subject);

  stage = "database_fixture_guard";
  store = new PostgresUsageStore(config.DATABASE_URL, catalog, config.MONTHLY_CREDIT_LIMIT,
    config.DATABASE_SSL, config.DATABASE_CA_CERT, config.MAX_DAILY_RESERVED_CREDITS);
  store.pool.on("error", () => { console.error("PICA_LIFECYCLE_FAIL database_connection"); process.exitCode = 1; });
  guard = await store.pool.connect();
  assert.equal(guard.connection.stream.encrypted, true);
  assert.equal(guard.connection.stream.authorized, true);
  await guard.query("BEGIN");
  await guard.query("SET LOCAL statement_timeout='10000ms'");
  await guard.query("SET LOCAL idle_in_transaction_session_timeout='60000ms'");
  // Transaction-scoped lock also works through Supabase's transaction pooler.
  const lock = await guard.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked", [fixture.label]);
  assert.equal(lock.rows[0].locked, true);
  const auth = await guard.query("SELECT id FROM auth.users WHERE id=$1 OR lower(email)=$2 LIMIT 1", [fixture.subject, fixture.email]);
  assert.equal(auth.rows.length, 0); // Never operate on a real authenticated account.
  const users = await guard.query("SELECT id,email,stripe_customer_id FROM app_users WHERE id=$1 OR lower(email)=$2 OR stripe_customer_id=$3",
    [fixture.subject, fixture.email, customerId]);
  assert.ok(users.rows.length <= 1);
  if (users.rows.length) {
    assert.equal(users.rows[0].id, fixture.subject);
    assert.equal(users.rows[0].email, fixture.email);
    assert.ok([null, customerId].includes(users.rows[0].stripe_customer_id));
  } else assert.equal(mode, "init");
  if (mode !== "init") assert.equal(users.rows[0].stripe_customer_id, customerId);
  const clock = await guard.query("SELECT now() AS now");
  const identity = { subject: fixture.subject, email: fixture.email, accessToken: "synthetic-accounting-fixture",
    verifiedAt: new Date(clock.rows[0].now.getTime() - 40 * 86400000).toISOString() };

  stage = mode;
  if (mode === "init") {
    // The backdated verification belongs solely to this unauthenticated fixture.
    await store.account(identity);
    assert.equal(await store.ensureStripeCustomer(identity, async () => customerId), customerId);
    report("INITIALIZED", { fixture: fixture.label, customerId, syntheticAccountingOnly: true });
  } else if (mode === "settleSyntheticUsage") {
    const existing = await guard.query("SELECT state,reserved_credits,charged_credits,included_reserved,purchased_reserved FROM ai_requests WHERE user_id=$1 AND request_id=$2",
      [fixture.subject, fixture.requestId]);
    if (existing.rows.length) {
      const row = existing.rows[0];
      assert.equal(row.reserved_credits, 100);
      assert.equal(row.included_reserved, 0);
      assert.equal(row.purchased_reserved, 100);
      assert.ok(["reserved", "completed"].includes(row.state));
      if (row.state === "completed") assert.equal(row.charged_credits, 100);
    } else {
      const account = await store.account(identity);
      assert.equal(account.usage.remaining, 0);
      assert.ok(account.usage.purchasedRemaining >= 100);
      await store.reserve(identity, fixture.requestId, 100);
    }
    // Resume a known reservation safely after an unknown prior job outcome.
    await store.reconcile(identity, fixture.requestId, 100);
    report("SYNTHETIC_USAGE", { credits: 100, requestId: fixture.requestId, actualGeminiCalls: 0 });
  } else if (mode === "createCreditCheckout") {
    const purchases = await guard.query("SELECT count(*)::integer AS count FROM credit_purchases WHERE user_id=$1", [fixture.subject]);
    assert.ok(purchases.rows[0].count < 3); // Bound successful fixture purchases.
    const open = await stripe.checkout.sessions.list({ customer: customerId, status: "open", limit: 10, expand: ["data.line_items"] });
    assert.equal(open.has_more, false);
    assert.ok(open.data.length <= 1);
    let url;
    if (open.data.length) {
      const session = open.data[0];
      assert.equal(session.mode, "payment");
      assert.equal(session.metadata?.pica_user_id, fixture.subject);
      assert.equal(session.metadata?.pica_pack, "credits-1500");
      assert.equal(session.line_items?.data.length, 1);
      assert.equal(session.line_items.data[0].price.id, config.STRIPE_CREDIT_PACK_PRICE_ID);
      assert.equal(session.line_items.data[0].quantity, 1);
      url = session.url;
    } else {
      const billing = new StripeBillingProvider(config.STRIPE_SECRET_KEY, config.STRIPE_WEBHOOK_SECRET,
        catalog, config.PUBLIC_BASE_URL, stripe);
      url = (await store.withBillingLock(identity, () => billing.createCreditCheckout(customerId, identity, "credits-1500"))).url;
    }
    const checkout = new URL(url);
    assert.equal(checkout.protocol, "https:");
    assert.equal(checkout.hostname, "checkout.stripe.com");
    assert.equal(checkout.username, "");
    assert.equal(checkout.password, "");
    report("CHECKOUT", { syntheticAccountingOnly: true, url });
  }

  stage = "show";
  // Read-only snapshot: do not refresh, reset, or fabricate grants for inspection.
  const wallet = await guard.query("SELECT purchased_credits FROM app_users WHERE id=$1", [fixture.subject]);
  const periods = await guard.query(`SELECT kind,starts_at,ends_at,credit_limit,used_credits,subscription_id,
    starts_at<=now() AND ends_at>now() AND (kind='trial' OR EXISTS(SELECT 1 FROM subscriptions s
      WHERE s.stripe_subscription_id=p.subscription_id AND s.status='active' AND s.current_period_end>now())) AS active
    FROM credit_periods p WHERE user_id=$1 ORDER BY starts_at LIMIT 20`, [fixture.subject]);
  const purchases = await guard.query("SELECT payment_intent_id,granted_credits,refunded_credits FROM credit_purchases WHERE user_id=$1 ORDER BY payment_intent_id LIMIT 10", [fixture.subject]);
  report("SNAPSHOT", { fixture: fixture.label, customerId, syntheticAccountingOnly: true,
    purchasedCreditsInternal: wallet.rows[0].purchased_credits,
    purchasedCreditsDisplayed: Math.max(0, wallet.rows[0].purchased_credits), periods: periods.rows, purchases: purchases.rows });
} catch {
  console.error(`PICA_LIFECYCLE_FAIL ${stage}_inspect_before_retry`);
  process.exitCode = 1;
} finally {
  if (guard) {
    await guard.query("ROLLBACK").catch(() => { process.exitCode = 1; });
    guard.release();
  }
  if (store) await store.close().catch(() => { process.exitCode = 1; });
  clearTimeout(deadline);
}
