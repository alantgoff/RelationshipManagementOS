ALTER TABLE "people" ADD COLUMN "lp_stage_since" timestamp with time zone;--> statement-breakpoint
-- The stage could have changed no later than the last edit, so this is a lower bound on time in stage.
UPDATE "people" SET "lp_stage_since" = "updated_at" WHERE "lp_stage" IS NOT NULL;
