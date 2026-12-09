// Run inside the built container via stdin; no credentials or external network.
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { buildApp } from "./dist/src/app.js";
import { SupabaseAuthProvider } from "./dist/src/auth.js";

assert.notEqual(process.getuid(), 0);
for (const path of ["dist/src/main.js", "dist/src/migrate.js", "dist/src/plans.js", "migrations/001_initial.sql", "migrations/002_credit_entitlements.sql", "migrations/003_beta_launch.sql"]) {
  await access(path);
}
const unexpected = new Proxy({}, {
  get() { throw new Error("Unexpected provider access in container smoke test"); },
});
const app = buildApp({
  auth: new SupabaseAuthProvider({ url: "https://smoke.invalid", publishableKey: "sb_publishable_smokeonly" }),
  billing: unexpected,
  ai: unexpected,
  store: unexpected,
  billingEnabled: true,
  model: "smoke-only",
  maxOutputTokens: 8192,
  maxThinkingTokens: 8192,
});
try {
  const origin = await app.listen({ host: "127.0.0.1", port: 8080 });
  const landing = await fetch(origin);
  assert.equal(landing.status, 200);
  assert.match(await landing.text(), /Return to Pica and choose Refresh/);
  const health = await fetch(`${origin}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  const config = await fetch(`${origin}/v1/config`);
  assert.equal(config.status, 200);
  assert.deepEqual(await config.json(), { auth: { method: "email-code" }, billingEnabled: true });
  const account = await fetch(`${origin}/v1/account`);
  assert.equal(account.status, 401);
  console.log("PICA_CONTAINER_SMOKE_PASS: non-root; compiled entrypoints; migration; HTTP health/config; unauthenticated account rejected; network disabled");
} finally {
  await app.close();
}
