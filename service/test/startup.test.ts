import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("entrypoint failure logging", () => {
  it.each(["main", "migrate"])("fails %s safely without logging configuration values", (entrypoint) => {
    const result = spawnSync(process.execPath, ["--import", "tsx", `src/${entrypoint}.ts`], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
      timeout: 10_000,
      env: {
        NODE_ENV: "production",
        PUBLIC_BASE_URL: "https://service.example",
        DATABASE_URL: "postgresql://user:synthetic-private-password@invalid host/db",
        SUPABASE_URL: "https://project.supabase.co",
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic_test",
        STRIPE_SECRET_KEY: ["rk", "test", "51SyntheticPicaKey0000000000000000"].join("_"),
        STRIPE_WEBHOOK_SECRET: "whsec_placeholder",
        STRIPE_PRICE_ID: "price_placeholder",
        GEMINI_API_KEY: "gemini_placeholder",
        TEST_ACCOUNT_EMAILS: "writer@example.com",
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(entrypoint === "main"
      ? "Pica service startup failed. Check configuration and connectivity.\n"
      : "Pica database migration failed. Check configuration and database access.\n");
    expect(result.stderr).not.toContain("synthetic-private-password");
  });
});
