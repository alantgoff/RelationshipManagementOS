ALTER TABLE "user_settings" ADD COLUMN "timezone_chosen" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- An owner whose timezone is not the default picked it; UTC may be either, so it stays open to the browser's.
UPDATE "user_settings" SET "timezone_chosen" = true WHERE "timezone" <> 'UTC';
