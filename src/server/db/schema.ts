import {
  customType,
  pgTable,
  pgEnum,
  text,
  integer,
  boolean,
  timestamp,
  date,
  numeric,
  jsonb,
  serial,
  bigserial,
  uniqueIndex,
  index,
  primaryKey,
} from "drizzle-orm/pg-core";

/*
 * Data model.
 *
 * Google Drive and the Bid Tracker sheet stay the record Patrick sees; these
 * tables hold what the app works with: mirrors of JobTread and the sheets
 * (keyed by their external IDs so syncs are idempotent), plus the detail a
 * sheet handles badly — extracted bid lines, the scope matrix, plugs, history.
 */

/** Raw bytes (Postgres bytea) as a Node Buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

const money = (name: string) => numeric(name, { precision: 14, scale: 2 });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

// ---------------------------------------------------------------- people

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name"),
  pictureUrl: text("picture_url"),
  role: text("role", { enum: ["admin", "estimator", "viewer"] }).notNull().default("estimator"),
  createdAt: createdAt(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
});

export const sessions = pgTable("sessions", {
  /** SHA-256 of the cookie token; the raw token never touches the database. */
  tokenHash: text("token_hash").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- jobs & vendors

export const jobs = pgTable("jobs", {
  id: serial("id").primaryKey(),
  jobtreadJobId: text("jobtread_job_id").unique(),
  name: text("name").notNull(),
  /** JobTread job number, e.g. "32". */
  number: text("number"),
  address: text("address"),
  /** Town or city, as JobTread records it on the job's location. */
  city: text("city"),
  /** Short code used in Package and Bid IDs, e.g. BLAN. */
  jobCode: text("job_code").unique(),
  driveFolderId: text("drive_folder_id"),
  bidResponsesFolderId: text("bid_responses_folder_id"),
  bidTrackerSheetId: text("bid_tracker_sheet_id"),
  shadowBudgetSheetId: text("shadow_budget_sheet_id"),
  status: text("status", { enum: ["active", "closed"] }).notNull().default("active"),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  /** When this job's budget lines were last pulled from JobTread. */
  budgetSyncedAt: timestamp("budget_synced_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const vendors = pgTable("vendors", {
  id: serial("id").primaryKey(),
  jobtreadAccountId: text("jobtread_account_id").unique(),
  name: text("name").notNull(),
  /** File-name form without the company suffix, e.g. "Atoro" for Atoro HVAC Inc. */
  shortName: text("short_name"),
  type: text("type"),
  trades: text("trades").array().notNull().default([]),
  contactName: text("contact_name"),
  email: text("email"),
  phone: text("phone"),
  /** Extra sender domains used to recognise unsolicited bids. */
  emailDomains: text("email_domains").array().notNull().default([]),
  coiExpires: date("coi_expires"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------- budget (mirror of the shadow budget)

export const budgetLines = pgTable(
  "budget_lines",
  {
    id: serial("id").primaryKey(),
    jobId: integer("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    /** Shadow budget Line ID, e.g. BLAN-001 (lines from the shadow budget only). */
    lineCode: text("line_code"),
    drawLine: text("draw_line"),
    /** Two-digit CSI division when the line or its group names one, e.g. "31". */
    csiDivision: text("csi_division"),
    lineName: text("line_name").notNull(),
    description: text("description"),
    /** JobTread cost group path, e.g. "Trade Work" or "04 Masonry > Chimney". */
    costGroup: text("cost_group"),
    /** JobTread cost code number and name, e.g. "3-4700" / "INSULATION". */
    costCode: text("cost_code"),
    costCodeName: text("cost_code_name"),
    trade: text("trade"),
    costType: text("cost_type"),
    budgetPrice: money("budget_price"),
    budgetCost: money("budget_cost"),
    awardedVendor: text("awarded_vendor"),
    committedCost: money("committed_cost"),
    jobtreadCostItemId: text("jobtread_cost_item_id"),
    /** JobTread's order, so the budget reads the way it does there. */
    sortOrder: integer("sort_order").notNull().default(0),
    /** Set when the line disappears from JobTread; kept so package links survive. */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("budget_lines_job_code_uq").on(t.jobId, t.lineCode),
    uniqueIndex("budget_lines_jobtread_uq").on(t.jobtreadCostItemId),
  ],
);

// ---------------------------------------------------------------- packages & bids

export const packageStatus = pgEnum("package_status", [
  "draft",
  "out_to_bid",
  "leveling",
  "awarded",
  "cancelled",
]);

export const packages = pgTable("packages", {
  id: serial("id").primaryKey(),
  jobId: integer("job_id")
    .notNull()
    .references(() => jobs.id, { onDelete: "cascade" }),
  /** Bid Tracker Package ID, e.g. BLAN-06. */
  packageCode: text("package_code").notNull().unique(),
  trade: text("trade").notNull(),
  csiDivision: text("csi_division"),
  scopeSummary: text("scope_summary"),
  budgetCost: money("budget_cost"),
  rfbDocId: text("rfb_doc_id"),
  dueDate: date("due_date"),
  status: packageStatus("status").notNull().default("draft"),
  /** The Packages row in the Airtable Bid Request Tracker. */
  airtableRecordId: text("airtable_record_id").unique(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const packageBudgetLines = pgTable(
  "package_budget_lines",
  {
    packageId: integer("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    budgetLineId: integer("budget_line_id")
      .notNull()
      .references(() => budgetLines.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.packageId, t.budgetLineId] })],
);

/** Mirrors the Bid Tracker's statuses. */
export const bidStatus = pgEnum("bid_status", [
  "to_invite",
  "drafted",
  "sent",
  "followed_up",
  "received",
  "declined",
  "no_response",
  "awarded",
  "not_awarded",
]);

export const bids = pgTable(
  "bids",
  {
    id: serial("id").primaryKey(),
    /** Bid Tracker Bid ID, e.g. BLAN-06-01. Appears in email subjects as [BLAN-06-01]. */
    bidCode: text("bid_code").notNull().unique(),
    packageId: integer("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    vendorId: integer("vendor_id").references(() => vendors.id),
    vendorName: text("vendor_name").notNull(),
    contactName: text("contact_name"),
    email: text("email"),
    status: bidStatus("status").notNull().default("to_invite"),
    sentDate: date("sent_date"),
    followupsSent: integer("followups_sent").notNull().default(0),
    gmailThreadId: text("gmail_thread_id"),
    receivedDate: date("received_date"),
    /** Comparable total as submitted (excludes out-of-scope extras). */
    bidAmount: money("bid_amount"),
    /** Bid amount plus plugs for excluded / silent scope items. */
    leveledAmount: money("leveled_amount"),
    inclusionsExclusions: text("inclusions_exclusions"),
    unsolicited: boolean("unsolicited").notNull().default(false),
    notes: text("notes"),
    /** The Bids row in the Airtable Bid Request Tracker. */
    airtableRecordId: text("airtable_record_id").unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("bids_package_idx").on(t.packageId)],
);

export const extractionStatus = pgEnum("extraction_status", [
  "pending",
  "extracting",
  "extracted",
  "needs_review",
  "reviewed",
  "failed",
]);

/** One file a vendor sent (a bid can have revisions, so several documents). */
export const bidDocuments = pgTable(
  "bid_documents",
  {
    id: serial("id").primaryKey(),
    packageId: integer("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    /** Set once extraction has identified (or the uploader chose) the vendor. */
    bidId: integer("bid_id").references(() => bids.id, { onDelete: "set null" }),
    /** Vendor chosen at upload; overrides what extraction detects. */
    vendorId: integer("vendor_id").references(() => vendors.id),
    source: text("source", { enum: ["gmail", "upload", "drive"] }).notNull(),
    gmailMessageId: text("gmail_message_id"),
    driveFileId: text("drive_file_id"),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull().default("application/pdf"),
    sizeBytes: integer("size_bytes"),
    sha256: text("sha256").notNull(),
    /**
     * The uploaded file, kept only until extraction succeeds. Drive is the
     * system of record for bid files; this is a hand-off, not storage.
     */
    fileData: bytea("file_data"),
    uploadedBy: integer("uploaded_by").references(() => users.id),
    quoteNumber: text("quote_number"),
    quoteDate: date("quote_date"),
    validUntil: date("valid_until"),
    statedTotal: money("stated_total"),
    computedTotal: money("computed_total"),
    extractionStatus: extractionStatus("extraction_status").notNull().default("pending"),
    /** Structured output from extraction, kept for audit and re-processing. */
    extraction: jsonb("extraction"),
    /** Problems found in the bid (missing date, totals that don't add up, ...). */
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    error: text("error"),
    extractedAt: timestamp("extracted_at", { withTimezone: true }),
    supersededBy: integer("superseded_by"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("bid_documents_package_sha_uq").on(t.packageId, t.sha256),
    index("bid_documents_bid_idx").on(t.bidId),
  ],
);

export const bidLineItems = pgTable(
  "bid_line_items",
  {
    id: serial("id").primaryKey(),
    bidDocumentId: integer("bid_document_id")
      .notNull()
      .references(() => bidDocuments.id, { onDelete: "cascade" }),
    /** "Base" or an alternate label such as "Option A". */
    variant: text("variant").notNull().default("Base"),
    kind: text("kind", { enum: ["base", "alternate", "addon", "extra", "allowance", "tax", "freight"] })
      .notNull()
      .default("base"),
    lineNo: text("line_no"),
    /** Section path on the bid, e.g. "Utilities - Drainage > Drain Pipe". */
    section: text("section"),
    /** Work area as the vendor labels it, e.g. "Exterior Walls". */
    label: text("label"),
    description: text("description").notNull(),
    /** Performance spec, e.g. "R-21" or "U-0.29". */
    spec: text("spec"),
    thickness: text("thickness"),
    quantity: numeric("quantity", { precision: 14, scale: 4 }),
    unit: text("unit"),
    unitPrice: money("unit_price"),
    extendedPrice: money("extended_price"),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("bid_line_items_doc_idx").on(t.bidDocumentId)],
);

// ---------------------------------------------------------------- leveling

/** The checklist every bid in a package is measured against (from the RFB and budget lines). */
export const scopeItems = pgTable(
  "scope_items",
  {
    id: serial("id").primaryKey(),
    packageId: integer("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    code: text("code"),
    description: text("description").notNull(),
    budgetLineId: integer("budget_line_id").references(() => budgetLines.id),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("scope_items_package_idx").on(t.packageId)],
);

export const coverageStatus = pgEnum("coverage_status", [
  "included",
  "excluded",
  "allowance",
  "silent",
  "not_applicable",
]);

export const plugSource = pgEnum("plug_source", ["other_bids", "budget", "history", "manual"]);

/** One cell of the leveling matrix: how a bid (variant) covers a scope item. */
export const scopeCoverage = pgTable(
  "scope_coverage",
  {
    id: serial("id").primaryKey(),
    scopeItemId: integer("scope_item_id")
      .notNull()
      .references(() => scopeItems.id, { onDelete: "cascade" }),
    bidId: integer("bid_id")
      .notNull()
      .references(() => bids.id, { onDelete: "cascade" }),
    variant: text("variant").notNull().default("Base"),
    status: coverageStatus("status").notNull().default("silent"),
    amount: money("amount"),
    plugAmount: money("plug_amount"),
    plugSource: plugSource("plug_source"),
    note: text("note"),
    /** Set when a person overrode the automatic value. */
    overriddenBy: integer("overridden_by").references(() => users.id),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("scope_coverage_cell_uq").on(t.scopeItemId, t.bidId, t.variant)],
);

// ---------------------------------------------------------------- audit

export const activityLog = pgTable(
  "activity_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** User id, or null for the system (cron, sync). */
    userId: integer("user_id").references(() => users.id),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    action: text("action").notNull(),
    detail: jsonb("detail"),
  },
  (t) => [index("activity_log_entity_idx").on(t.entityType, t.entityId)],
);

// ---------------------------------------------------------------- background work

export const taskStatus = pgEnum("task_status", ["queued", "running", "done", "failed", "cancelled"]);

/**
 * The background task queue. Velocity has cron but no long-running workers, so
 * every minute a cron run claims tasks from here (FOR UPDATE SKIP LOCKED),
 * works until its time budget is spent, and exits. Leases let a later run pick
 * up a task whose run was killed.
 */
export const backgroundTasks = pgTable(
  "background_tasks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull().default({}),
    status: taskStatus("status").notNull().default("queued"),
    priority: integer("priority").notNull().default(100),
    /** Prevents the same work being queued twice (e.g. one Gmail message, one schedule slot). */
    dedupeKey: text("dedupe_key").unique(),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lockedBy: text("locked_by"),
    lastError: text("last_error"),
    result: jsonb("result"),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("background_tasks_claim_idx").on(t.status, t.priority, t.runAfter)],
);

/** One row per cron invocation, so the app can show whether cron is actually running. */
export const cronRuns = pgTable("cron_runs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  runner: text("runner").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  tasksEnqueued: integer("tasks_enqueued").notNull().default(0),
  tasksRun: integer("tasks_run").notNull().default(0),
  tasksFailed: integer("tasks_failed").notNull().default(0),
  error: text("error"),
});

/** Small key/value store for sync cursors (Gmail historyId, last tracker sync, ...). */
export const syncState = pgTable("sync_state", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});
