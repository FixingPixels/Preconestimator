import pg from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema";
import { config } from "../config";

export type Db = NodePgDatabase<typeof schema>;

let pool: pg.Pool | undefined;
let db: Db | undefined;

const SSL_PARAMS = ["sslmode", "ssl", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat"];

export interface SslOptions {
  /** Force an encrypted connection. Also implied by sslmode=require/verify-* in the URL. */
  ssl?: boolean;
  /** PEM certificate of the database's CA. When given, the server certificate is verified against it. */
  caCert?: string;
}

/**
 * Pool settings from a connection string. TLS is decided here rather than by
 * the URL: node-postgres treats sslmode=require as strict verify-full and lets
 * the URL override the ssl option, which fails against managed databases with
 * private CAs. So SSL parameters are stripped from the URL and set explicitly:
 * encrypted, verified only when the provider's CA certificate is supplied.
 */
export function poolConfig(url: string | undefined, opts: SslOptions = {}): pg.PoolConfig {
  if (!url) {
    // No URL: node-postgres reads PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE.
    const useSsl = opts.ssl || Boolean(opts.caCert);
    return { ssl: useSsl ? sslSettings(opts.caCert) : undefined };
  }
  const parsed = new URL(url);
  const mode = parsed.searchParams.get("sslmode");
  const urlWantsSsl = mode !== null && mode !== "disable" && mode !== "allow";
  for (const p of SSL_PARAMS) parsed.searchParams.delete(p);

  const useSsl = opts.ssl || urlWantsSsl || Boolean(opts.caCert);
  return { connectionString: parsed.toString(), ssl: useSsl ? sslSettings(opts.caCert) : undefined };
}

function sslSettings(caCert: string | undefined): pg.PoolConfig["ssl"] {
  return caCert ? { ca: caCert, rejectUnauthorized: true } : { rejectUnauthorized: false };
}

export function createPool(url: string | undefined, opts: SslOptions = {}, max = 5): pg.Pool {
  return new pg.Pool({ ...poolConfig(url, opts), max });
}

export function createDb(p: pg.Pool): Db {
  return drizzle(p, { schema });
}

export function getPool(): pg.Pool {
  const c = config();
  pool ??= createPool(c.DATABASE_URL, {
    ssl: c.DATABASE_SSL,
    caCert: c.DATABASE_CA_CERT_BASE64 ? Buffer.from(c.DATABASE_CA_CERT_BASE64, "base64").toString("utf8") : undefined,
  });
  return pool;
}

export function getDb(): Db {
  db ??= createDb(getPool());
  return db;
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
  db = undefined;
}
