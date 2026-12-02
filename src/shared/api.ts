/** Response shapes shared by the API and the React client. */

export interface Me {
  id: number;
  email: string;
  name: string | null;
  pictureUrl: string | null;
  role: "admin" | "estimator" | "viewer";
}

export interface JobSummary {
  id: number;
  name: string;
  jobCode: string | null;
  status: "active" | "closed";
  packages: number;
  bidsOut: number;
  bidsReceived: number;
  nextDue: string | null;
  lastSyncedAt: string | null;
}

export type IntegrationKey = "googleSignIn" | "googleWorkspace" | "jobtread" | "claude";

export interface SystemStatus {
  integrations: Record<IntegrationKey, boolean>;
  cron: {
    lastRunAt: string | null;
    lastFinishedAt: string | null;
    lastError: string | null;
    recent: Array<{
      id: number;
      startedAt: string;
      finishedAt: string | null;
      tasksEnqueued: number;
      tasksRun: number;
      tasksFailed: number;
      error: string | null;
    }>;
  };
  tasks: {
    counts: Record<string, number>;
    failed: Array<{ id: number; type: string; attempts: number; lastError: string | null; finishedAt: string | null }>;
    recent: Array<{ id: number; type: string; status: string; createdAt: string; finishedAt: string | null }>;
  };
  taskTypes: Array<{ type: string; description: string }>;
  schedules: Array<{ type: string; when: string }>;
}

export interface TestResult {
  ok: boolean;
  detail: Record<string, unknown> | null;
  error: string | null;
}
