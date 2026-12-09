import { catalogFromConfig } from "./plans.js";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { loadConfig } from "./config.js";
import { PostgresUsageStore } from "./store.js";

/** Keep connection strings and database error details out of platform logs. */
async function migrate(): Promise<void> {
  const config = loadConfig(process.env);
  const catalog = catalogFromConfig(config);
  const store = new PostgresUsageStore(config.DATABASE_URL, catalog, config.MONTHLY_CREDIT_LIMIT, config.DATABASE_SSL, config.DATABASE_CA_CERT);
  try {
    // Run from the service directory (npm --prefix service also sets this correctly).
    // Checked-in migrations are idempotent and each owns its DDL transaction.
    const directory = resolve("migrations");
    const files = (await readdir(directory)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
    for (const file of files) await store.pool.query(await readFile(resolve(directory, file), "utf8"));
  } finally {
    await store.close();
  }
}

void migrate().catch(() => {
  console.error("Pica database migration failed. Check configuration and database access.");
  process.exitCode = 1;
});
