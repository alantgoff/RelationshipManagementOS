ALTER TABLE "people" ADD COLUMN "cadence_set_at" timestamp with time zone;--> statement-breakpoint
-- The last edit of any kind is the latest the schedule could have changed.
UPDATE "people" SET "cadence_set_at" = "updated_at";
