import { Pool } from "pg";

// One pool per process. On Vercel each serverless instance gets its own, which
// is why max is low -- a spike that cold-starts 20 instances must not open
// 20 x 20 connections against Postgres. Tune POOL_MAX with the deployment, not
// the code.
const globalForPool = globalThis as unknown as { pool?: Pool };

export const pool =
  globalForPool.pool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.POOL_MAX ?? 8),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    // Managed Postgres (Neon/Supabase/Vercel) terminates TLS with a cert the
    // sandbox CA bundle doesn't know; local dev has no TLS at all.
    ssl: process.env.DATABASE_SSL === "require" ? { rejectUnauthorized: false } : undefined,
  });

if (process.env.NODE_ENV !== "production") globalForPool.pool = pool;

export async function query<T = any>(text: string, params: any[] = []): Promise<T[]> {
  const res = await pool.query(text, params);
  return res.rows as T[];
}

export async function one<T = any>(text: string, params: any[] = []): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

/** Run `fn` inside a transaction on a dedicated connection. */
export async function tx<T>(fn: (c: import("pg").PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
