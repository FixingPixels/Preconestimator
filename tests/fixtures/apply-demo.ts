/**
 * Local demo only: records the fixture extractions against uploaded documents
 * 1 and 2, standing in for Claude when no API key is configured.
 *   PGDATABASE=... npx tsx tests/fixtures/apply-demo.ts
 */
import { getDb, closeDb } from "../../src/server/db/client";
import { applyExtraction } from "../../src/server/bids/intake";
import { massGreen, quality } from "./extractions";

const db = getDb();
console.log(await applyExtraction(db, 1, massGreen));
console.log(await applyExtraction(db, 2, quality));
await closeDb();
