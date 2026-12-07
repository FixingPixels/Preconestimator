ALTER TABLE "bids" ADD COLUMN "airtable_record_id" text;--> statement-breakpoint
ALTER TABLE "packages" ADD COLUMN "airtable_record_id" text;--> statement-breakpoint
ALTER TABLE "bids" ADD CONSTRAINT "bids_airtable_record_id_unique" UNIQUE("airtable_record_id");--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_airtable_record_id_unique" UNIQUE("airtable_record_id");