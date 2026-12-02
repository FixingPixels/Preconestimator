import pg from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema";
import { config } from "../config";

export type Db = NodePgDatabase<typeof schema>;

let pool: pg.Pool | undefined;
let db: Db | undefined;

export function createPool(url: string, ssl = false, max = 5): pg.Pool {
  return new pg.Pool({
    connectionString: url,
    max,
    ssl: ssl ? { rejectUnauthorized: false } : undefined,
  });
}

export function createDb(p: pg.Pool): Db {
  return drizzle(p, { schema });
}

export function getPool(): pg.Pool {
  const c = config();
  pool ??= createPool(c.DATABASE_URL, c.DATABASE_SSL);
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
