CREATE TYPE "public"."ask_kind" AS ENUM('hire', 'customer', 'investor', 'advice', 'other');--> statement-breakpoint
CREATE TYPE "public"."ask_status" AS ENUM('open', 'done', 'dropped');--> statement-breakpoint
CREATE TYPE "public"."candidate_state" AS ENUM('idea', 'asked', 'introduced', 'helped', 'no_fit');--> statement-breakpoint
CREATE TABLE "ask_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"ask_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"state" "candidate_state" DEFAULT 'idea' NOT NULL,
	"state_since" timestamp with time zone DEFAULT now() NOT NULL,
	"introduced_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" "ask_kind" DEFAULT 'other' NOT NULL,
	"title" text NOT NULL,
	"detail" text,
	"status" "ask_status" DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ask_candidates" ADD CONSTRAINT "ask_candidates_ask_id_asks_id_fk" FOREIGN KEY ("ask_id") REFERENCES "public"."asks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ask_candidates" ADD CONSTRAINT "ask_candidates_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asks" ADD CONSTRAINT "asks_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ask_candidates_ask_person_idx" ON "ask_candidates" USING btree ("ask_id","person_id");--> statement-breakpoint
CREATE INDEX "ask_candidates_person_idx" ON "ask_candidates" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "ask_candidates_user_state_idx" ON "ask_candidates" USING btree ("user_id","state");--> statement-breakpoint
CREATE INDEX "asks_user_status_idx" ON "asks" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "asks_company_idx" ON "asks" USING btree ("company_id");