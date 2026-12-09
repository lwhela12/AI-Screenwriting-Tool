import type { PoolConfig } from "pg";

/** Keep provider connection-string options from weakening certificate verification. */
export function databasePoolOptions(connectionString: string, ssl: boolean, ca?: string): PoolConfig {
  let url: URL;
  try { url = new URL(connectionString); }
  catch { throw new Error("DATABASE_URL must be a valid PostgreSQL URL"); }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("DATABASE_URL must be PostgreSQL");
  if (ssl && [...url.searchParams.keys()].some((key) => key.toLowerCase().startsWith("ssl") || key.toLowerCase() === "uselibpqcompat")) {
    throw new Error("DATABASE_URL must not override enforced TLS settings");
  }
  return {
    connectionString,
    ssl: ssl ? {
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
    } : false,
    max: 10,
    connectionTimeoutMillis: 10_000,
  };
}
