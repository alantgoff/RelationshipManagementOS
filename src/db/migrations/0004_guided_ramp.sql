ALTER TABLE "user_settings" ADD COLUMN IF NOT EXISTS "level" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN IF NOT EXISTS "level_seen" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN IF NOT EXISTS "show_all_features" boolean DEFAULT false NOT NULL;