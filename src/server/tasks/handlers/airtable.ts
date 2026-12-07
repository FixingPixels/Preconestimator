import type { TaskDefinition } from "../registry";
import { syncAirtable } from "../../integrations/airtable-sync";

/**
 * Pull jobs, packages and invitations from the Airtable Bid Request Tracker,
 * then push the bids Larkin Bids has received and read. Safe to retry: rows
 * are matched by stored record ID, Bid ID, or package + vendor before anything
 * is created, and pushes only write the app's own fields.
 */
export const airtableSyncTask: TaskDefinition = {
  type: "airtable.sync",
  description: "Sync bids with the Airtable Bid Request Tracker",
  timeoutSeconds: 240,
  run: (_payload, { db, config, signal }) => syncAirtable(db, config, { signal }),
};
