import type { TaskDefinition } from "../registry";
import { syncJobTread } from "../../integrations/jobtread-sync";

export const jobtreadSyncTask: TaskDefinition = {
  type: "jobtread.sync",
  description: "Mirror JobTread jobs and vendors (trades, COI expiry, contacts)",
  timeoutSeconds: 120,
  run: async (_payload, { db, config }) => syncJobTread(db, config),
};
