ALTER TABLE "bid_documents" DROP CONSTRAINT "bid_documents_bid_id_bids_id_fk";
--> statement-breakpoint
DROP INDEX "bid_documents_sha_uq";--> statement-breakpoint
ALTER TABLE "bid_documents" ADD COLUMN "package_id" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD COLUMN "vendor_id" integer;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD COLUMN "mime_type" text DEFAULT 'application/pdf' NOT NULL;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD COLUMN "size_bytes" integer;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD COLUMN "file_data" "bytea";--> statement-breakpoint
ALTER TABLE "bid_documents" ADD COLUMN "uploaded_by" integer;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD COLUMN "warnings" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD COLUMN "extracted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bid_line_items" ADD COLUMN "spec" text;--> statement-breakpoint
ALTER TABLE "bid_line_items" ADD COLUMN "thickness" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "number" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD CONSTRAINT "bid_documents_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD CONSTRAINT "bid_documents_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD CONSTRAINT "bid_documents_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bid_documents" ADD CONSTRAINT "bid_documents_bid_id_bids_id_fk" FOREIGN KEY ("bid_id") REFERENCES "public"."bids"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bid_documents_package_sha_uq" ON "bid_documents" USING btree ("package_id","sha256");--> statement-breakpoint
CREATE INDEX "bid_documents_bid_idx" ON "bid_documents" USING btree ("bid_id");