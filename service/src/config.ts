import { z } from "zod";
import { databasePoolOptions } from "./database.js";

const booleanString = z.enum(["true", "false"]).transform((value) => value === "true");
const stripeSecretKey = z.string().regex(
  /^(?:sk|rk)_(?:test|live)_[A-Za-z0-9]{16,512}$/,
  "STRIPE_SECRET_KEY must be a Stripe server key beginning with sk_test_, rk_test_, sk_live_, or rk_live_",
);
const testAccountEmails = z.string().transform((value) => value.split(",").map((email) => email.trim().toLowerCase()))
  .pipe(z.array(z.email().max(254)).min(1));
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  ALLOW_INSECURE_LOCALHOST: booleanString.default(false),
  PORT: z.coerce.number().int().positive().default(8080),
  PUBLIC_BASE_URL: z.string().url(),
  DATABASE_URL: z.string().min(1),
  DATABASE_SSL: booleanString.default(true),
  DATABASE_CA_CERT: z.string().transform((value) => value.replace(/\\n/g, "\n")).optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(3).default(0),
  SUPABASE_URL: z.string().url(),
  SUPABASE_PUBLISHABLE_KEY: z.string().regex(/^sb_publishable_[A-Za-z0-9_-]{1,512}$/),
  STRIPE_SECRET_KEY: stripeSecretKey,
  STRIPE_WEBHOOK_SECRET: z.string().min(10),
  STRIPE_PRICE_ID: z.string().startsWith("price_").optional(),
  STRIPE_PLUS_PRICE_ID: z.string().startsWith("price_").optional(),
  STRIPE_PRO_PRICE_ID: z.string().startsWith("price_").optional(),
  STRIPE_CREDIT_PACK_PRICE_ID: z.string().startsWith("price_").optional(),
  ALLOW_LIVE_STRIPE: booleanString.default(false),
  BETA_PRO_MODE: booleanString.default(false),
  TRIAL_CREDITS: z.coerce.number().int().min(100).max(1_000_000).optional(),
  TEST_ACCOUNT_EMAILS: testAccountEmails.optional(),
  AI_PROVIDER: z.enum(["anthropic", "gemini"]).optional(),
  ANTHROPIC_API_KEY: z.string().min(10).optional(),
  ANTHROPIC_WIF_FEDERATION_RULE_ID: z.string().min(1).optional(),
  ANTHROPIC_WIF_ORGANIZATION_ID: z.string().min(1).optional(),
  ANTHROPIC_WIF_SERVICE_ACCOUNT_ID: z.string().min(1).optional(),
  ANTHROPIC_WIF_WORKSPACE_ID: z.string().min(1).optional(),
  ANTHROPIC_MODEL: z.string().min(1).default("claude-opus-5-5"),
  GEMINI_API_KEY: z.string().min(10).optional(),
  GEMINI_MODEL: z.string().min(1).default("gemini-3.8-flash"),
  MAX_DAILY_RESERVED_CREDITS: z.coerce.number().int().min(1000).max(100000000).default(100000),
  MONTHLY_CREDIT_LIMIT: z.coerce.number().int().positive().default(10000),
  MAX_OUTPUT_TOKENS: z.coerce.number().int().min(1).max(65536).default(8192),
  MAX_THINKING_TOKENS: z.coerce.number().int().min(0).max(65536).default(8192),
  AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).optional(),
  GEMINI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(90000),
});

export type Config = z.infer<typeof schema> & {
  RESOLVED_AI_PROVIDER: "anthropic" | "gemini";
  RESOLVED_AI_MODEL: string;
  RESOLVED_AI_TIMEOUT_MS: number;
};

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = schema.parse(env);
  const wifFields = [
    parsed.ANTHROPIC_WIF_FEDERATION_RULE_ID,
    parsed.ANTHROPIC_WIF_ORGANIZATION_ID,
    parsed.ANTHROPIC_WIF_SERVICE_ACCOUNT_ID,
    parsed.ANTHROPIC_WIF_WORKSPACE_ID,
  ];
  const wifCount = wifFields.filter(Boolean).length;
  if (wifCount > 0 && wifCount < 4) {
    throw new Error("All four ANTHROPIC_WIF_* variables must be set together");
  }
  const hasAnthropicWif = wifCount === 4;
  const hasAnthropicAuth = hasAnthropicWif || Boolean(parsed.ANTHROPIC_API_KEY);
  const provider: "anthropic" | "gemini" = parsed.AI_PROVIDER
    ?? (hasAnthropicAuth ? "anthropic" : parsed.GEMINI_API_KEY ? "gemini" : "anthropic");
  if (provider === "anthropic" && !hasAnthropicAuth) {
    throw new Error("ANTHROPIC_API_KEY or ANTHROPIC_WIF_* variables are required when AI_PROVIDER is anthropic");
  }
  if (provider === "gemini" && !parsed.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is required when AI_PROVIDER is gemini");
  }
  const config: Config = {
    ...parsed,
    RESOLVED_AI_PROVIDER: provider,
    RESOLVED_AI_MODEL: provider === "anthropic" ? parsed.ANTHROPIC_MODEL : parsed.GEMINI_MODEL,
    RESOLVED_AI_TIMEOUT_MS: parsed.AI_TIMEOUT_MS ?? parsed.GEMINI_TIMEOUT_MS,
  };
  const ids = [config.STRIPE_PLUS_PRICE_ID, config.STRIPE_PRO_PRICE_ID, config.STRIPE_CREDIT_PACK_PRICE_ID].filter(Boolean);
  if (new Set(ids).size !== ids.length) throw new Error("Stripe offers must use distinct price IDs");
  const url = new URL(config.PUBLIC_BASE_URL);
  databasePoolOptions(config.DATABASE_URL, config.DATABASE_SSL, config.DATABASE_CA_CERT);
  if (config.NODE_ENV === "production" && url.protocol !== "https:") {
    throw new Error("PUBLIC_BASE_URL must use HTTPS in production");
  }
  if (config.NODE_ENV === "production" && !config.DATABASE_SSL) throw new Error("DATABASE_SSL must be true in production");
  if (/^(?:sk|rk)_live_/.test(config.STRIPE_SECRET_KEY) && !config.ALLOW_LIVE_STRIPE) {
    throw new Error("Live Stripe credentials require ALLOW_LIVE_STRIPE=true");
  }
  if (config.NODE_ENV === "production" && /^(?:sk|rk)_test_/.test(config.STRIPE_SECRET_KEY) && !config.TEST_ACCOUNT_EMAILS?.length) {
    throw new Error("TEST_ACCOUNT_EMAILS is required with test Stripe credentials in production");
  }
  if (url.protocol !== "https:" && !(config.ALLOW_INSECURE_LOCALHOST && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("Insecure PUBLIC_BASE_URL is allowed only for explicit local development");
  }
  const authUrl = new URL(config.SUPABASE_URL);
  if (authUrl.username || authUrl.password || authUrl.search || authUrl.hash || !["", "/"].includes(authUrl.pathname)) {
    throw new Error("SUPABASE_URL must be a project origin without credentials, path, query, or fragment");
  }
  if (authUrl.protocol !== "https:" && !(config.NODE_ENV !== "production" && config.ALLOW_INSECURE_LOCALHOST && authUrl.protocol === "http:" && ["localhost", "127.0.0.1"].includes(authUrl.hostname))) {
    throw new Error("SUPABASE_URL must use HTTPS except for explicit local development");
  }
  return config;
}
