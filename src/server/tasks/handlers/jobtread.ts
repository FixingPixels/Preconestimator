import { sql } from "drizzle-orm";
import type { TaskDefinition } from "../registry";
import { PermanentTaskError } from "../registry";
import { syncJobTread } from "../../integrations/jobtread-sync";
import { applySuggestedBudgets, syncJobBudget } from "../../integrations/jobtread-budget";
import { syncState } from "../../db/schema";

export const jobtreadSyncTask: TaskDefinition = {
  type: "jobtread.sync",
  description: "Mirror JobTread jobs and vendors (trades, COI expiry, contacts)",
  timeoutSeconds: 120,
  run: async (_payload, { db, config }) => syncJobTread(db, config),
};

/** One job's budget, on demand from the job page. */
export const jobtreadBudgetTask: TaskDefinition = {
  type: "jobtread.syncBudget",
  description: "Pull one job's budget lines from JobTread",
  timeoutSeconds: 120,
  async run(payload, { db, config }) {
    const jobId = Number(payload.jobId);
    if (!Number.isInteger(jobId)) throw new PermanentTaskError("jobId missing");
    return syncJobBudget(db, config, jobId);
  },
};

/** Scheduled: keep budgets current for every job that is bidding (has packages). */
export const jobtreadBudgetsTask: TaskDefinition = {
  type: "jobtread.syncBudgets",
  description: "Pull budget lines from JobTread for every job with bid packages",
  timeoutSeconds: 240,
  async run(_payload, { db, config, signal }) {
    const result = await db.execute(sql`
      SELECT DISTINCT j.id FROM jobs j JOIN packages p ON p.job_id = j.id
       WHERE j.jobtread_job_id IS NOT NULL AND j.status = 'active' ORDER BY j.id`);
    const synced: number[] = [];
    const failed: Array<{ jobId: number; error: string }> = [];
    for (const row of result.rows as Array<{ id: number }>) {
      if (signal.aborted) break;
      try {
        await syncJobBudget(db, config, row.id);
        synced.push(row.id);
      } catch (err) {
        // One job's problem shouldn't stop the others.
        failed.push({ jobId: row.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (failed.length && !synced.length) throw new Error(`Budget sync failed: ${failed.map((f) => `job ${f.jobId}: ${f.error}`).join("; ")}`);
    return { synced, failed };
  },
};

/**
 * Job page "Apply suggested budgets from JobTread": refresh the job's budget,
 * then link suggested lines to every package that has none. The summary is
 * kept in sync_state for the job page.
 */
export const applySuggestedBudgetsTask: TaskDefinition = {
  type: "budget.applySuggested",
  description: "Refresh a job's budget from JobTread and link suggested lines to its packages",
  timeoutSeconds: 180,
  async run(payload, { db, config }) {
    const jobId = Number(payload.jobId);
    if (!Number.isInteger(jobId)) throw new PermanentTaskError("jobId missing");
    if (config.JOBTREAD_GRANT_KEY) await syncJobBudget(db, config, jobId);
    const report = await applySuggestedBudgets(db, jobId);
    await db
      .insert(syncState)
      .values({ key: `budget.applied:${jobId}`, value: report })
      .onConflictDoUpdate({ target: syncState.key, set: { value: report, updatedAt: new Date() } });
    return { applied: report.applied.length, noSuggestion: report.noSuggestion.length, shared: report.shared.length };
  },
};
