import { catalogFromConfig } from "./plans.js";
import { loadConfig } from "./config.js";
import { SupabaseAuthProvider } from "./auth.js";
import { StripeBillingProvider } from "./billing.js";
import { GeminiProvider } from "./gemini.js";
import { PostgresUsageStore } from "./store.js";
import { buildApp } from "./app.js";

/** Never send raw configuration or provider exceptions to platform logs. */
async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const catalog = catalogFromConfig(config);
  const store = new PostgresUsageStore(config.DATABASE_URL, catalog, config.MONTHLY_CREDIT_LIMIT, config.DATABASE_SSL, config.DATABASE_CA_CERT, config.MAX_DAILY_RESERVED_CREDITS);
  const app = buildApp({
    auth: new SupabaseAuthProvider({ url: config.SUPABASE_URL, publishableKey: config.SUPABASE_PUBLISHABLE_KEY }),
    billing: new StripeBillingProvider(config.STRIPE_SECRET_KEY, config.STRIPE_WEBHOOK_SECRET, catalog, config.PUBLIC_BASE_URL),
    ai: new GeminiProvider(
      config.GEMINI_API_KEY,
      config.GEMINI_MODEL,
      config.MAX_OUTPUT_TOKENS,
      config.MAX_THINKING_TOKENS,
      config.GEMINI_TIMEOUT_MS,
    ),
    store,
    billingEnabled: !config.BETA_PRO_MODE && (catalog.plans.length > 0 || catalog.creditPacks.length > 0),
    catalog,
    model: config.GEMINI_MODEL,
    maxOutputTokens: config.MAX_OUTPUT_TOKENS,
    maxThinkingTokens: config.MAX_THINKING_TOKENS,
    trustProxyHops: config.TRUST_PROXY_HOPS,
    ...(config.TEST_ACCOUNT_EMAILS ? { testAccountEmails: config.TEST_ACCOUNT_EMAILS } : {}),
  });

  const shutdown = async () => {
    await app.close();
    await store.close();
  };
  const stop = () => void shutdown().catch(() => {
    console.error("Pica service shutdown failed.");
    process.exitCode = 1;
  });
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  try {
    await app.listen({ host: "0.0.0.0", port: config.PORT });
  } catch {
    await store.close();
    throw new Error("Pica service startup failed.");
  }
}

void main().catch(() => {
  console.error("Pica service startup failed. Check configuration and connectivity.");
  process.exitCode = 1;
});
