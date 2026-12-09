// Run inside the reviewed release image as a one-off Cloud Run job.
// Credentials arrive only through Secret Manager-backed environment variables.
// Output is limited to fixed stage names; never print provider errors or payloads.
import assert from "node:assert/strict";
import pg from "pg";
import Stripe from "stripe";
import { loadConfig } from "./dist/src/config.js";
import { databasePoolOptions } from "./dist/src/database.js";
import { GeminiProvider } from "./dist/src/gemini.js";
import { catalogFromConfig } from "./dist/src/plans.js";

let stage = "configuration";
let pool;
try {
  const config = loadConfig(process.env);
  assert.equal(config.ALLOW_LIVE_STRIPE, false);
  assert.match(config.STRIPE_SECRET_KEY, /^(?:sk|rk)_test_/);
  console.log("PICA_PREFLIGHT_PASS configuration");

  stage = "database_connection";
  pool = new pg.Pool(databasePoolOptions(config.DATABASE_URL, true, config.DATABASE_CA_CERT));
  const client = await pool.connect();
  try {
    stage = "database_tls";
    // With Supavisor, pg_stat_ssl describes the pooler-to-Postgres connection.
    // Inspect our actual TLS socket to verify the Cloud Run-to-pooler connection.
    assert.equal(client.connection.stream.encrypted, true);
    assert.equal(client.connection.stream.authorized, true);
    console.log("PICA_PREFLIGHT_PASS database_client_tls");
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '10000ms'");
    const tls = await client.query("SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()");
    assert.equal(typeof tls.rows[0]?.ssl, "boolean");
    console.log(tls.rows[0].ssl ? "PICA_PREFLIGHT_INFO database_pooler_upstream_tls_enabled" : "PICA_PREFLIGHT_INFO database_pooler_upstream_tls_disabled");
    stage = "database_schema_permissions";
    const names = ["app_users", "subscriptions", "usage_periods", "ai_requests", "stripe_events", "auth_rate_limits", "credit_periods", "credit_purchases"];
    const result = await client.query(`
      SELECT c.relname, c.relrowsecurity,
        has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS anon_access,
        has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS user_access
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`, [names]);
    assert.equal(result.rows.length, names.length);
    for (const row of result.rows) {
      assert.equal(row.relrowsecurity, true);
      assert.equal(row.anon_access, false);
      assert.equal(row.user_access, false);
    }
    // Fail before deployment if the old schema is still installed.
    await client.query("SELECT trial_started_at, trial_ends_at, purchased_credits, credits_migrated, credits_migration_at FROM app_users LIMIT 0");
    await client.query("SELECT current_period_start, payment_confirmed FROM subscriptions LIMIT 0");
    await client.query("SELECT credit_period_id, included_reserved, purchased_reserved, lease_expires_at FROM ai_requests LIMIT 0");
    await client.query("ROLLBACK");
  } finally { client.release(); }
  await pool.end();
  pool = undefined;
  console.log("PICA_PREFLIGHT_PASS database_tls_and_schema");

  stage = "supabase_auth_configuration";
  const authSettings = await fetch(`${config.SUPABASE_URL}/auth/v1/settings`, {
    headers: { apikey: config.SUPABASE_PUBLISHABLE_KEY }, signal: AbortSignal.timeout(15000),
  });
  assert.equal(authSettings.status, 200);
  await authSettings.body?.cancel();
  console.log("PICA_PREFLIGHT_PASS supabase_auth_configuration");

  stage = "stripe_restricted_test_access";
  const stripe = new Stripe(config.STRIPE_SECRET_KEY, { timeout: 15000, maxNetworkRetries: 0 });
  const customers = await stripe.customers.list({ limit: 1 });
  assert.equal(customers.object, "list");
  const sessions = await stripe.checkout.sessions.list({ limit: 1, status: "open", expand: ["data.line_items"] });
  assert.equal(sessions.object, "list");
  const subscriptions = await stripe.subscriptions.list({ limit: 1 });
  assert.equal(subscriptions.object, "list");
  const catalog = catalogFromConfig(config);
  for (const plan of catalog.plans) {
    const price = await stripe.prices.retrieve(plan.priceId);
    assert.equal(price.active, true);
    assert.equal(price.currency, "usd");
    assert.equal(price.unit_amount, plan.priceUSD * 100);
    assert.equal(price.recurring?.interval, "day");
    assert.equal(price.recurring?.interval_count, 30);
  }
  if (catalog.plans.length) assert.equal((await stripe.invoices.list({ limit: 1 })).object, "list");
  for (const pack of catalog.creditPacks) {
    const price = await stripe.prices.retrieve(pack.priceId);
    assert.equal(price.active, true);
    assert.equal(price.currency, "usd");
    assert.equal(price.unit_amount, pack.priceUSD * 100);
    assert.equal(price.type, "one_time");
  }
  if (catalog.creditPacks.length) {
    assert.equal((await stripe.paymentIntents.list({ limit: 1 })).object, "list");
    assert.equal((await stripe.charges.list({ limit: 1 })).object, "list");
  }
  console.log("PICA_PREFLIGHT_PASS stripe_restricted_test_access");

  stage = "gemini_generation";
  const ai = new GeminiProvider(config.GEMINI_API_KEY, config.GEMINI_MODEL, 512, 128, 30000);
  let text = "";
  const usage = await ai.stream({ instructions: "This is a connectivity test. Reply exactly READY.",
    turns: [{ role: "user", text: "Reply exactly READY." }], json: false },
    new AbortController().signal, (chunk) => { text += chunk; });
  assert.ok(text.trim().length > 0);
  assert.ok(usage.promptTokenCount > 0);
  console.log("PICA_PREFLIGHT_PASS gemini_generation");
  console.log("PICA_PREFLIGHT_COMPLETE");
} catch (error) {
  console.error(`PICA_PREFLIGHT_FAIL ${stage}`);
  const safeCodes = new Set(["SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID", "ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "28P01", "28000", "42501", "ERR_ASSERTION"]);
  if (safeCodes.has(error?.code)) console.error(`PICA_PREFLIGHT_ERROR_CODE ${error.code}`);
  process.exitCode = 1;
} finally {
  if (pool) await pool.end().catch(() => {});
}
