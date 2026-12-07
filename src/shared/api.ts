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
}
