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
  number: string | null;
  address: string | null;
  city: string | null;
  jobCode: string | null;
  status: "active" | "closed";
  packages: number;
  bidsOut: number;
  bidsReceived: number;
  nextDue: string | null;
  lastSyncedAt: string | null;
}

export type IntegrationKey = "googleSignIn" | "googleWorkspace" | "jobtread" | "claude" | "airtable";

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
  airtable: { lastRun: AirtableSyncReport | null };
}

/** What the last Airtable sync did (see src/server/integrations/airtable-sync.ts). */
export interface AirtableSyncReport {
  at: string;
  ok: boolean;
  error?: string;
  pulled: { packagesCreated: number; packagesUpdated: number; bidsCreated: number; bidsUpdated: number };
  pushed: { created: number; updated: number; bidIdsChanged: number };
  skipped: Array<{ item: string; reason: string }>;
  notInAirtable: string[];
}

export interface TestResult {
  ok: boolean;
  detail: Record<string, unknown> | null;
  error: string | null;
}

export interface PackageSummary {
  id: number;
  packageCode: string;
  trade: string;
  csiDivision: string | null;
  scopeSummary: string | null;
  budgetCost: number | null;
  dueDate: string | null;
  status: "draft" | "out_to_bid" | "leveling" | "awarded" | "cancelled";
  bidCount: number;
  lowBid: number | null;
  /** Budget lines linked to the package; its budget is their cost when there are any. */
  budgetLineCount: number;
}

export interface JobDetail {
  id: number;
  name: string;
  number: string | null;
  address: string | null;
  jobCode: string | null;
  jobtreadJobId: string | null;
  status: "active" | "closed";
  packages: PackageSummary[];
  budget: JobBudget;
}

export type ExtractionStatus = "pending" | "extracting" | "extracted" | "needs_review" | "reviewed" | "failed";

export interface DocumentView {
  id: number;
  fileName: string;
  sizeBytes: number | null;
  extractionStatus: ExtractionStatus;
  error: string | null;
  warnings: string[];
  quoteNumber: string | null;
  quoteDate: string | null;
  validUntil: string | null;
  validityTerms: string | null;
  statedTotal: number | null;
  computedTotal: number | null;
  createdAt: string;
  extractedAt: string | null;
  /** True while the uploaded file is still held for (re-)reading. */
  canRetry: boolean;
}

export interface LineView {
  variant: string;
  kind: "base" | "alternate" | "addon" | "allowance" | "extra" | "tax" | "freight";
  section: string | null;
  area: string | null;
  description: string;
  spec: string | null;
  thickness: string | null;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  extendedPrice: number | null;
}

export interface BidView {
  id: number;
  bidCode: string;
  vendorId: number | null;
  vendorName: string;
  inJobTread: boolean;
  coiExpires: string | null;
  contactName: string | null;
  email: string | null;
  status: string;
  receivedDate: string | null;
  bidAmount: number | null;
  unsolicited: boolean;
  paymentTerms: string | null;
  addressedTo: string | null;
  inclusions: string[];
  exclusions: string[];
  document: DocumentView | null;
  lines: LineView[];
}

export interface VendorOption {
  id: number;
  name: string;
  coiExpires: string | null;
}

export interface PackageDetail {
  package: PackageSummary & { jobId: number; jobName: string; jobCode: string | null };
  bids: BidView[];
  /** Uploads not yet attached to a bid (waiting, being read, or failed). */
  pending: DocumentView[];
  vendors: VendorOption[];
  /** The job's whole budget (for choosing lines), linked lines marked by their packages. */
  jobBudget: JobBudget;
  /** Lines linked to this package. */
  budgetLineIds: number[];
  /** Lines the app thinks belong to this package, best first. */
  suggestedLineIds: number[];
}

export interface BudgetLineView {
  id: number;
  name: string;
  description: string | null;
  group: string | null;
  costCode: string | null;
  costCodeName: string | null;
  costType: string | null;
  csiDivision: string | null;
  /** Larkin's cost; bids are compared against this. */
  cost: number;
  /** Cost plus builder's fee. */
  price: number;
  /** Gone from JobTread since the last sync. */
  removed: boolean;
  /** Packages the line is linked to; a cancelled one no longer counts it. */
  packages: Array<{ id: number; packageCode: string; cancelled: boolean }>;
}

export interface JobBudget {
  syncedAt: string | null;
  /** A refresh from JobTread is queued or running. */
  syncing: boolean;
  /** "Apply suggested budgets" is queued or running. */
  applying: boolean;
  /** What the last "Apply suggested budgets" did. */
  lastApply: ApplySuggestedReport | null;
  lines: BudgetLineView[];
  totalCost: number;
  totalPrice: number;
}

export interface ApplySuggestedReport {
  at: string;
  applied: Array<{ packageCode: string; lines: string[]; total: number; basis: "name" | "division" }>;
  /** Packages that already had lines linked: left as they were. */
  kept: string[];
  noSuggestion: string[];
  /** Budget lines now counted in more than one package. */
  shared: Array<{ line: string; packages: string[] }>;
  /** Cancelled packages: skipped. Missing from reports saved before this was added. */
  cancelled?: string[];
}
