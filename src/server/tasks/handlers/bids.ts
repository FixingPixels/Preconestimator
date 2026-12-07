import { eq } from "drizzle-orm";
import { bidDocuments } from "../../db/schema";
import type { Config } from "../../config";
import { applyExtraction, extractionContext } from "../../bids/intake";
import { queueAirtableSync } from "../../integrations/airtable-sync";
import { claudeExtractor, type Extractor } from "../../integrations/claude-extract";
import type { TaskDefinition } from "../registry";

/**
 * Reads an uploaded bid with Claude and records it. One Claude call can't be
 * split across ticks, so the task gets its own time limit. Safe to retry: a
 * document whose file was already consumed is skipped, and applyExtraction
 * replaces rather than appends.
 */
export function bidExtractTask(makeExtractor: (c: Config) => Extractor = claudeExtractor): TaskDefinition {
  return {
    type: "bid.extract",
    description: "Read an uploaded bid PDF with Claude and record its lines, totals and terms",
    timeoutSeconds: 600,
    async run(payload, { db, config, signal }) {
      const documentId = Number(payload.documentId);
      const [doc] = await db.select().from(bidDocuments).where(eq(bidDocuments.id, documentId));
      // Deleted from the package page before it was read.
      if (!doc) return { skipped: "upload was deleted" };
      if (!doc.fileData) return { skipped: "already extracted" };

      await db.update(bidDocuments).set({ extractionStatus: "extracting", error: null }).where(eq(bidDocuments.id, documentId));
      try {
        const extraction = await makeExtractor(config)(
          { pdf: doc.fileData, fileName: doc.fileName, context: await extractionContext(db, doc.packageId) },
          signal,
        );
        const result = await applyExtraction(db, documentId, extraction);
        // Airtable's Bid Request Tracker picks the bid up shortly after.
        await queueAirtableSync(db, config, `bid ${result.bidId} read`);
        return result;
      } catch (err) {
        // Shown on the package page; the queue decides whether to retry.
        await db
          .update(bidDocuments)
          .set({ extractionStatus: "failed", error: err instanceof Error ? err.message : String(err) })
          .where(eq(bidDocuments.id, documentId));
        throw err;
      }
    },
  };
}
