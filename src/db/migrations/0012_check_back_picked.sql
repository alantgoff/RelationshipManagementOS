ALTER TABLE "companies" ADD COLUMN "revisit_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "kind_before_won" "company_kind";