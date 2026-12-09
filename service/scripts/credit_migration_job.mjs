// Inject with `node --input-type=module --eval CODE` or stdin from /app in the
// reviewed image. This script is transferred separately, not added to the image.
// Operator prerequisite: ingress is closed and the old writer has drained.
// Read-only by default. Only the exact apply flag below permits migration 002.
// Never print configuration, connection URLs, SQL errors, or provider payloads.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { loadConfig } from "./dist/src/config.js";
import { databasePoolOptions } from "./dist/src/database.js";

let stage = "configuration";
let client;
let transactionOpen = false;
const deadline = setTimeout(() => {
  console.error("PICA_CREDIT_MIGRATION_FAIL deadline");
  process.exit(1); // Closing the connection rolls back any uncommitted transaction.
}, 180_000);

/** Do not expose session identities or query text in job output. */
async function requireDrained() {
  await client.query("SELECT pg_stat_clear_snapshot()");
  const sessions = await client.query(`SELECT count(*)::integer AS count FROM pg_stat_activity
    WHERE datname=current_database() AND usename=current_user
      AND backend_type='client backend' AND pid<>pg_backend_pid()
      AND state IS DISTINCT FROM 'idle'`);
  const reservations = await client.query("SELECT count(*)::integer AS count FROM ai_requests WHERE state='reserved'");
  console.log(`PICA_CREDIT_MIGRATION_COUNT nonidle_sessions ${sessions.rows[0].count}`);
  console.log(`PICA_CREDIT_MIGRATION_COUNT reserved_requests ${reservations.rows[0].count}`);
  assert.equal(sessions.rows[0].count, 0);
  assert.equal(reservations.rows[0].count, 0);
}

/** Validate the changed schema and access restrictions before committing. */
async function verifySchema() {
  const names = ["app_users", "subscriptions", "usage_periods", "ai_requests", "stripe_events", "auth_rate_limits", "credit_periods", "credit_purchases"];
  const result = await client.query(`SELECT c.relname, c.relrowsecurity,
      has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS anon_access,
      has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS user_access,
      EXISTS (SELECT 1 FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
        WHERE a.grantee=0) AS public_access
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=ANY($1::text[])`, [names]);
  assert.equal(result.rows.length, names.length);
  for (const row of result.rows) {
    assert.equal(row.relrowsecurity, true);
    assert.equal(row.anon_access, false);
    assert.equal(row.user_access, false);
    assert.equal(row.public_access, false);
  }
  await client.query("SELECT trial_eligible, trial_started_at, trial_ends_at, purchased_credits, credits_migrated, credits_migration_at FROM app_users LIMIT 0");
  await client.query("SELECT current_period_start, payment_confirmed FROM subscriptions LIMIT 0");
  await client.query("SELECT credit_period_id, included_reserved, purchased_reserved, lease_expires_at FROM ai_requests LIMIT 0");
  console.log("PICA_CREDIT_MIGRATION_PASS schema_and_permissions");
}

try {
  const config = loadConfig(process.env);
  assert.equal(config.NODE_ENV, "production");
  assert.equal(config.ALLOW_LIVE_STRIPE, false);
  assert.equal(config.DATABASE_SSL, true);
  assert.ok(config.DATABASE_CA_CERT);
  assert.match(config.STRIPE_SECRET_KEY, /^(?:sk|rk)_test_/);
  assert.deepEqual(config.TEST_ACCOUNT_EMAILS, ["lucas@whelanpartners.com"]);
  assert.equal(config.STRIPE_PLUS_PRICE_ID, "price_1UMuK8AYQrxDRZdf6bMK5bTI");
  assert.equal(config.STRIPE_PRO_PRICE_ID, "price_1UMuKnAYQrxDRZdfoGHw2fNk");
  assert.equal(config.STRIPE_CREDIT_PACK_PRICE_ID, "price_1UMuLNAYQrxDRZdfdiZ7FSmZ");
  assert.equal(config.STRIPE_PRICE_ID, "price_1ULyCAAYQrxDRZdfbgzWyCbo");
  assert.equal(config.MONTHLY_CREDIT_LIMIT, 10000);
  assert.equal(config.PUBLIC_BASE_URL, "https://pica-managed-ai-587124972197.us-east1.run.app");
  assert.equal(config.SUPABASE_URL, "https://eyvzogflkzkndcftslgh.supabase.co");
  // A misspelled flag must not silently become an apply operation.
  assert.ok([undefined, "false", "true"].includes(process.env.PICA_APPLY_CREDIT_MIGRATION));
  const apply = process.env.PICA_APPLY_CREDIT_MIGRATION === "true";
  const url = new URL(config.DATABASE_URL);
  assert.equal(url.hostname, "aws-0-us-east-2.pooler.supabase.com");
  assert.equal(decodeURIComponent(url.username), "postgres.eyvzogflkzkndcftslgh");
  assert.equal(url.port, "6543");
  assert.equal(url.pathname, "/postgres");
  assert.equal(url.search, "");
  assert.equal(url.hash, "");
  assert.ok(url.password);
  url.port = "5432"; // Same approved credential; session pooling for bounded DDL.
  console.log("PICA_CREDIT_MIGRATION_PASS configuration");

  stage = "database_connection";
  client = new pg.Client(databasePoolOptions(url.toString(), true, config.DATABASE_CA_CERT));
  client.on("error", () => {
    console.error("PICA_CREDIT_MIGRATION_FAIL database_connection");
    process.exitCode = 1;
  });
  await client.connect();
  assert.equal(client.connection.stream.encrypted, true);
  assert.equal(client.connection.stream.authorized, true);
  console.log("PICA_CREDIT_MIGRATION_PASS database_client_tls");

  stage = "drain_check";
  await client.query("BEGIN READ ONLY");
  transactionOpen = true;
  await client.query("SET LOCAL statement_timeout='10000ms'");
  await requireDrained();
  await client.query("ROLLBACK");
  transactionOpen = false;
  console.log("PICA_CREDIT_MIGRATION_PASS drain_check");

  if (apply) {
    stage = "migration_source";
    const migration = await readFile("migrations/002_credit_entitlements.sql", "utf8");
    // Pin the exact reviewed transaction before substituting its outer boundary.
    assert.equal(createHash("sha256").update(migration).digest("hex"), "0b91aaa068378c306d2e4b63d0b1f4577c2cae4d22c6a25e617571f0d6e8a2f6");
    assert.ok(migration.startsWith("BEGIN;\n") && migration.endsWith("COMMIT;\n"));
    const body = migration.slice("BEGIN;\n".length, -"COMMIT;\n".length);

    stage = "migration_transaction";
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query("SET LOCAL lock_timeout='5000ms'");
    await client.query("SET LOCAL statement_timeout='60000ms'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout='30000ms'");
    await client.query("LOCK TABLE app_users, subscriptions, usage_periods, ai_requests, stripe_events, auth_rate_limits IN ACCESS EXCLUSIVE MODE");
    // Recheck under table locks to catch writes racing the first drain sample.
    await requireDrained();
    await client.query(body);
    stage = "schema_verification";
    await verifySchema();
    stage = "commit";
    await client.query("COMMIT");
    transactionOpen = false;
    console.log("PICA_CREDIT_MIGRATION_APPLIED 002_credit_entitlements");
  } else {
    console.log("PICA_CREDIT_MIGRATION_READ_ONLY_COMPLETE");
  }
} catch {
  // A failure during COMMIT has an unknown outcome: inspect before retry/rollback.
  console.error(`PICA_CREDIT_MIGRATION_FAIL ${stage}`);
  process.exitCode = 1;
} finally {
  if (transactionOpen && client) await client.query("ROLLBACK").catch(() => {});
  if (client) await client.end().catch(() => { process.exitCode = 1; });
  clearTimeout(deadline);
}
