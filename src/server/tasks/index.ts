import { TaskRegistry } from "./registry";
import { pruneTask, pingTask } from "./handlers/system";

/** Every task type the cron runner knows how to execute. */
export function buildRegistry(): TaskRegistry {
  return new TaskRegistry().register(pruneTask).register(pingTask);
}
