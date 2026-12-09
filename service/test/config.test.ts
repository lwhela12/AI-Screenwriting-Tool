import { describe, expect, it } from "vitest";
import { Client } from "pg";
import { loadConfig } from "../src/config.js";
import { databasePoolOptions } from "../src/database.js";

const syntheticStripeKey = (prefix: "sk" | "rk", mode: "test" | "live") =>
  [prefix, mode, "51SyntheticPicaKey0000000000000000"].join("_");

const stripeKeys = {
  standardTest: syntheticStripeKey("sk", "test"),
  restrictedTest: syntheticStripeKey("rk", "test"),
  standardLive: syntheticStripeKey("sk", "live"),
  restrictedLive: syntheticStripeKey("rk", "live"),
} as const;

function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    PUBLIC_BASE_URL: "https://service.example",
    DATABASE_URL: "postgresql://user:pass@db.example/pica",
    DATABASE_SSL: "true",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic_test",
    STRIPE_SECRET_KEY: stripeKeys.standardTest,
    STRIPE_WEBHOOK_SECRET: "whsec_placeholder",
    STRIPE_PRICE_ID: "price_placeholder",
    TEST_ACCOUNT_EMAILS: "writer@example.com",
    GEMINI_API_KEY: "gemini_placeholder",
    ...overrides,
  };
}

describe("production configuration", () => {
  it.each([stripeKeys.standardTest, stripeKeys.restrictedTest])("requires an allowlist for production test billing: %s", (key) => {
    const values = env({ STRIPE_SECRET_KEY: key });
    delete values.TEST_ACCOUNT_EMAILS;
    expect(() => loadConfig(values)).toThrow("TEST_ACCOUNT_EMAILS is required");
  });

  it.each(["", " ", "not-an-email", "writer@example.com,", "writer@example.com,*@example.com"])("rejects invalid allowlists: %s", (list) => {
    expect(() => loadConfig(env({ TEST_ACCOUNT_EMAILS: list }))).toThrow();
  });

  it("normalizes explicit email addresses without broadening them", () => {
    expect(loadConfig(env({ TEST_ACCOUNT_EMAILS: " Writer@Example.com , second+test@example.com " })).TEST_ACCOUNT_EMAILS)
      .toEqual(["writer@example.com", "second+test@example.com"]);
  });

  it("allows live mode without a list, while retaining an explicitly configured list", () => {
    const values = env({ STRIPE_SECRET_KEY: stripeKeys.restrictedLive, ALLOW_LIVE_STRIPE: "true" });
    delete values.TEST_ACCOUNT_EMAILS;
    expect(loadConfig(values).TEST_ACCOUNT_EMAILS).toBeUndefined();
    expect(loadConfig({ ...values, TEST_ACCOUNT_EMAILS: "writer@example.com" }).TEST_ACCOUNT_EMAILS).toEqual(["writer@example.com"]);
  });

  it("does not retain malformed database URLs on errors", () => {
    const connectionString = "postgresql://user:synthetic-private-password@invalid host/db";
    let failure: unknown;
    try {
      databasePoolOptions(connectionString, true);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toHaveProperty("input");
    expect(failure).not.toHaveProperty("cause");
    expect(String(failure)).not.toContain("synthetic-private-password");
  });

  it.each(["sslmode=disable", "ssl=0", "sslmode=no-verify", "uselibpqcompat=true"])(
    "rejects connection-string parameters that can override enforced database TLS: %s",
    (query) => {
      expect(() => loadConfig(env({ DATABASE_URL: `postgresql://user:pass@db.example/pica?${query}` })))
        .toThrow("must not override enforced TLS settings");
    },
  );

  it("retains rejectUnauthorized for a clean accepted connection string", () => {
    const config = loadConfig(env());
    const client = new Client(databasePoolOptions(config.DATABASE_URL, config.DATABASE_SSL));
    const parameters = client as unknown as { connectionParameters: { ssl: unknown } };
    expect(parameters.connectionParameters.ssl).toEqual({ rejectUnauthorized: true });
  });

  it("supports a supplied database CA while retaining certificate verification", () => {
    const config = loadConfig(env({ DATABASE_CA_CERT: "line-one\\nline-two" }));
    const client = new Client(databasePoolOptions(config.DATABASE_URL, config.DATABASE_SSL, config.DATABASE_CA_CERT));
    const parameters = client as unknown as { connectionParameters: { ssl: unknown } };
    expect(parameters.connectionParameters.ssl).toEqual({ rejectUnauthorized: true, ca: "line-one\nline-two" });
  });

  it("requires verified database TLS and HTTPS authentication in production", () => {
    expect(() => loadConfig(env({ DATABASE_SSL: "false" }))).toThrow("DATABASE_SSL must be true");
    expect(() => loadConfig(env({ SUPABASE_URL: "http://project.supabase.co" }))).toThrow("SUPABASE_URL must use HTTPS");
    expect(() => loadConfig(env({ SUPABASE_URL: "http://localhost:54321", ALLOW_INSECURE_LOCALHOST: "true" }))).toThrow("SUPABASE_URL must use HTTPS");
    expect(() => loadConfig(env({ SUPABASE_PUBLISHABLE_KEY: "" }))).toThrow();
    expect(() => loadConfig(env({ SUPABASE_PUBLISHABLE_KEY: "sb_secret_synthetic" }))).toThrow();
  });

  it.each(["https://user:pass@project.supabase.co", "https://project.supabase.co/auth/v1", "https://project.supabase.co?key=value", "https://project.supabase.co#fragment"])(
    "rejects an ambiguous authentication origin: %s", (url) => {
      expect(() => loadConfig(env({ SUPABASE_URL: url }))).toThrow("SUPABASE_URL must be a project origin");
    },
  );

  it("allows an explicit local Supabase development origin", () => {
    expect(loadConfig(env({ NODE_ENV: "development", ALLOW_INSECURE_LOCALHOST: "true", SUPABASE_URL: "http://127.0.0.1:54321" })).SUPABASE_URL)
      .toBe("http://127.0.0.1:54321");
  });

  it.each([stripeKeys.standardTest, stripeKeys.restrictedTest])(
    "accepts a supported Stripe test key: %s",
    (key) => {
      expect(loadConfig(env({ STRIPE_SECRET_KEY: key })).STRIPE_SECRET_KEY).toBe(key);
    },
  );

  it.each([
    "pk_test_51SyntheticPicaKey0000000000000000",
    "sk_sandbox_51SyntheticPicaKey0000000000000000",
    "rk_test_short",
    "rk_test_51SyntheticPicaKey_with_symbols",
  ])("rejects an unsupported or malformed Stripe server key: %s", (key) => {
    expect(() => loadConfig(env({ STRIPE_SECRET_KEY: key }))).toThrow("STRIPE_SECRET_KEY must be a Stripe server key");
  });

  it.each([stripeKeys.standardLive, stripeKeys.restrictedLive])(
    "rejects a live Stripe key until deliberately enabled: %s",
    (key) => {
      expect(() => loadConfig(env({ STRIPE_SECRET_KEY: key }))).toThrow("ALLOW_LIVE_STRIPE=true");
    },
  );

  it.each([stripeKeys.standardLive, stripeKeys.restrictedLive])(
    "accepts a live Stripe key only when deliberately enabled: %s",
    (key) => {
      expect(loadConfig(env({ STRIPE_SECRET_KEY: key, ALLOW_LIVE_STRIPE: "true" })).STRIPE_SECRET_KEY).toBe(key);
    },
  );

  it("supports Beta Pro mode and configurable trial/daily credit limits", () => {
    const defaults = loadConfig(env());
    expect(defaults.BETA_PRO_MODE).toBe(false);
    expect(defaults.TRIAL_CREDITS).toBeUndefined();
    expect(defaults.MAX_DAILY_RESERVED_CREDITS).toBe(100_000);

    const beta = loadConfig(env({ BETA_PRO_MODE: "true", TRIAL_CREDITS: "10000" }));
    expect(beta.BETA_PRO_MODE).toBe(true);
    expect(beta.TRIAL_CREDITS).toBe(10_000);

    expect(() => loadConfig(env({ TRIAL_CREDITS: "99" }))).toThrow();
    expect(() => loadConfig(env({ TRIAL_CREDITS: "1000001" }))).toThrow();
  });
});
