CREATE TYPE "public"."bid_status" AS ENUM('to_invite', 'drafted', 'sent', 'followed_up', 'received', 'declined', 'no_response', 'awarded', 'not_awarded');--> statement-breakpoint
CREATE TYPE "public"."coverage_status" AS ENUM('included', 'excluded', 'allowance', 'silent', 'not_applicable');--> statement-breakpoint
CREATE TYPE "public"."extraction_status" AS ENUM('pending', 'extracting', 'extracted', 'needs_review', 'reviewed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."package_status" AS ENUM('draft', 'out_to_bid', 'leveling', 'awarded', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."plug_source" AS ENUM('other_bids', 'budget', 'history', 'manual');--> statement-breakpoint
CREATE TYPE "public"."task_status" AS ENUM('queued', 'running', 'done', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "activity_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" integer,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"action" text NOT NULL,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "background_tasks" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "task_status" DEFAULT 'queued' NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"dedupe_key" text,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"locked_until" timestamp with time zone,
	"locked_by" text,
	"last_error" text,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "background_tasks_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "bid_documents" (
	"id" serial PRIMARY KEY NOT NULL,
	"bid_id" integer,
	"source" text NOT NULL,
	"gmail_message_id" text,
	"drive_file_id" text,
	"file_name" text NOT NULL,
	"sha256" text NOT NULL,
	"quote_number" text,
	"quote_date" date,
	"valid_until" date,
	"stated_total" numeric(14, 2),
	"computed_total" numeric(14, 2),
	"extraction_status" "extraction_status" DEFAULT 'pending' NOT NULL,
	"extraction" jsonb,
	"superseded_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bid_line_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"bid_document_id" integer NOT NULL,
	"variant" text DEFAULT 'Base' NOT NULL,
	"kind" text DEFAULT 'base' NOT NULL,
	"line_no" text,
	"label" text,
	"description" text NOT NULL,
	"quantity" numeric(14, 4),
	"unit" text,
	"unit_price" numeric(14, 2),
	"extended_price" numeric(14, 2),
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bids" (
	"id" serial PRIMARY KEY NOT NULL,
	"bid_code" text NOT NULL,
	"package_id" integer NOT NULL,
	"vendor_id" integer,
	"vendor_name" text NOT NULL,
	"contact_name" text,
	"email" text,
	"status" "bid_status" DEFAULT 'to_invite' NOT NULL,
	"sent_date" date,
	"followups_sent" integer DEFAULT 0 NOT NULL,
	"gmail_thread_id" text,
	"received_date" date,
	"bid_amount" numeric(14, 2),
	"leveled_amount" numeric(14, 2),
	"inclusions_exclusions" text,
	"unsolicited" boolean DEFAULT false NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bids_bid_code_unique" UNIQUE("bid_code")
);
--> statement-breakpoint
CREATE TABLE "budget_lines" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_id" integer NOT NULL,
	"line_code" text NOT NULL,
	"draw_line" text,
	"csi_division" text,
	"line_name" text NOT NULL,
	"trade" text,
	"cost_type" text,
	"budget_price" numeric(14, 2),
	"budget_cost" numeric(14, 2),
	"awarded_vendor" text,
	"committed_cost" numeric(14, 2),
	"jobtread_cost_item_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cron_runs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"runner" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"tasks_enqueued" integer DEFAULT 0 NOT NULL,
	"tasks_run" integer DEFAULT 0 NOT NULL,
	"tasks_failed" integer DEFAULT 0 NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"jobtread_job_id" text,
	"name" text NOT NULL,
	"job_code" text,
	"drive_folder_id" text,
	"bid_responses_folder_id" text,
	"bid_tracker_sheet_id" text,
	"shadow_budget_sheet_id" text,
	"status" text DEFAULT 'active' NOT NULL,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jobs_jobtread_job_id_unique" UNIQUE("jobtread_job_id"),
	CONSTRAINT "jobs_job_code_unique" UNIQUE("job_code")
);
--> statement-breakpoint
CREATE TABLE "package_budget_lines" (
	"package_id" integer NOT NULL,
	"budget_line_id" integer NOT NULL,
	CONSTRAINT "package_budget_lines_package_id_budget_line_id_pk" PRIMARY KEY("package_id","budget_line_id")
);
--> statement-breakpoint
CREATE TABLE "packages" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_id" integer NOT NULL,
	"package_code" text NOT NULL,
	"trade" text NOT NULL,
	"csi_division" text,
	"scope_summary" text,
	"budget_cost" numeric(14, 2),
	"rfb_doc_id" text,
	"due_date" date,
	"status" "package_status" DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "packages_package_code_unique" UNIQUE("package_code")
);
--> statement-breakpoint
CREATE TABLE "scope_coverage" (
	"id" serial PRIMARY KEY NOT NULL,
	"scope_item_id" integer NOT NULL,
	"bid_id" integer NOT NULL,
	"variant" text DEFAULT 'Base' NOT NULL,
	"status" "coverage_status" DEFAULT 'silent' NOT NULL,
	"amount" numeric(14, 2),
	"plug_amount" numeric(14, 2),
	"plug_source" "plug_source",
	"note" text,
	"overridden_by" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scope_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"package_id" integer NOT NULL,
	"code" text,
	"description" text NOT NULL,
	"budget_line_id" integer,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"picture_url" text,
	"role" text DEFAULT 'estimator' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "vendors" (
	"id" serial PRIMARY KEY NOT NULL,
	"jobtread_account_id" text,
	"name" text NOT NULL,
	"short_name" text,
	"type" text,
	"trades" text[] DEFAULT '{}' NOT NULL,
	"contact_name" text,
	"email" text,
	"phone" text,
	"email_domains" text[] DEFAULT '{}' NOT NULL,
	"coi_expires" date,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendors_jobtread_account_id_unique" UNIQUE("jobtread_account_id")
);
--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD CONSTRAINT "bid_documents_bid_id_bids_id_fk" FOREIGN KEY ("bid_id") REFERENCES "public"."bids"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bid_line_items" ADD CONSTRAINT "bid_line_items_bid_document_id_bid_documents_id_fk" FOREIGN KEY ("bid_document_id") REFERENCES "public"."bid_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bids" ADD CONSTRAINT "bids_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bids" ADD CONSTRAINT "bids_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_budget_lines" ADD CONSTRAINT "package_budget_lines_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_budget_lines" ADD CONSTRAINT "package_budget_lines_budget_line_id_budget_lines_id_fk" FOREIGN KEY ("budget_line_id") REFERENCES "public"."budget_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_coverage" ADD CONSTRAINT "scope_coverage_scope_item_id_scope_items_id_fk" FOREIGN KEY ("scope_item_id") REFERENCES "public"."scope_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_coverage" ADD CONSTRAINT "scope_coverage_bid_id_bids_id_fk" FOREIGN KEY ("bid_id") REFERENCES "public"."bids"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_coverage" ADD CONSTRAINT "scope_coverage_overridden_by_users_id_fk" FOREIGN KEY ("overridden_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_items" ADD CONSTRAINT "scope_items_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_items" ADD CONSTRAINT "scope_items_budget_line_id_budget_lines_id_fk" FOREIGN KEY ("budget_line_id") REFERENCES "public"."budget_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_log_entity_idx" ON "activity_log" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "background_tasks_claim_idx" ON "background_tasks" USING btree ("status","priority","run_after");--> statement-breakpoint
CREATE UNIQUE INDEX "bid_documents_sha_uq" ON "bid_documents" USING btree ("bid_id","sha256");--> statement-breakpoint
CREATE INDEX "bid_line_items_doc_idx" ON "bid_line_items" USING btree ("bid_document_id");--> statement-breakpoint
CREATE INDEX "bids_package_idx" ON "bids" USING btree ("package_id");--> statement-breakpoint
CREATE UNIQUE INDEX "budget_lines_job_code_uq" ON "budget_lines" USING btree ("job_id","line_code");--> statement-breakpoint
CREATE UNIQUE INDEX "scope_coverage_cell_uq" ON "scope_coverage" USING btree ("scope_item_id","bid_id","variant");--> statement-breakpoint
CREATE INDEX "scope_items_package_idx" ON "scope_items" USING btree ("package_id");