ALTER TABLE "budget_lines" ALTER COLUMN "line_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "budget_lines" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "budget_lines" ADD COLUMN "cost_group" text;--> statement-breakpoint
ALTER TABLE "budget_lines" ADD COLUMN "cost_code" text;--> statement-breakpoint
ALTER TABLE "budget_lines" ADD COLUMN "cost_code_name" text;--> statement-breakpoint
ALTER TABLE "budget_lines" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "budget_lines" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "budget_synced_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "budget_lines_jobtread_uq" ON "budget_lines" USING btree ("jobtread_cost_item_id");