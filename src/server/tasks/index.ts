import { TaskRegistry } from "./registry";
import { pruneTask, pingTask } from "./handlers/system";
import { jobtreadBudgetTask, jobtreadBudgetsTask, jobtreadSyncTask } from "./handlers/jobtread";
import { bidExtractTask } from "./handlers/bids";

/** Every task type the task runner knows how to execute. */
export function buildRegistry(): TaskRegistry {
  return new TaskRegistry()
    .register(pruneTask)
    .register(pingTask)
    .register(jobtreadSyncTask)
    .register(jobtreadBudgetTask)
    .register(jobtreadBudgetsTask)
    .register(bidExtractTask());
}
