import { TaskRegistry } from "./registry";
import { pruneTask, pingTask } from "./handlers/system";
import { applySuggestedBudgetsTask, jobtreadBudgetTask, jobtreadBudgetsTask, jobtreadSyncTask } from "./handlers/jobtread";
import { bidExtractTask } from "./handlers/bids";
import { airtableSyncTask } from "./handlers/airtable";

/** Every task type the task runner knows how to execute. */
export function buildRegistry(): TaskRegistry {
  return new TaskRegistry()
    .register(pruneTask)
    .register(pingTask)
    .register(jobtreadSyncTask)
    .register(jobtreadBudgetTask)
    .register(jobtreadBudgetsTask)
    .register(applySuggestedBudgetsTask)
    .register(bidExtractTask())
    .register(airtableSyncTask);
}
