CREATE TYPE "public"."company_kind" AS ENUM('startup', 'portfolio', 'investor', 'lp', 'other');--> statement-breakpoint
CREATE TYPE "public"."deal_stage" AS ENUM('new', 'met', 'diligence', 'partner_meeting', 'term_sheet', 'won', 'passed', 'lost', 'tracking');--> statement-breakpoint
CREATE TYPE "public"."round" AS ENUM('pre_seed', 'seed', 'series_a', 'series_b', 'growth');--> statement-breakpoint
ALTER TYPE "public"."role" ADD VALUE 'operator';--> statement-breakpoint
ALTER TYPE "public"."role" ADD VALUE 'corporate';--> statement-breakpoint
CREATE TABLE "companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"domain" text,
	"kind" "company_kind" DEFAULT 'other' NOT NULL,
	"sector" text,
	"round" "round",
	"location" text,
	"notes" text,
	"deal_stage" "deal_stage",
	"deal_stage_since" timestamp with time zone,
	"revisit_on" date,
	"source_person_id" uuid,
	"raising_usd" bigint,
	"pass_reason" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "company_id" uuid;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_source_person_id_people_id_fk" FOREIGN KEY ("source_person_id") REFERENCES "public"."people"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "companies_user_name_idx" ON "companies" USING btree ("user_id",lower("name"));--> statement-breakpoint
CREATE INDEX "companies_user_stage_idx" ON "companies" USING btree ("user_id","deal_stage");--> statement-breakpoint
CREATE INDEX "companies_source_idx" ON "companies" USING btree ("source_person_id");--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "people_company_idx" ON "people" USING btree ("company_id");--> statement-breakpoint
-- One company per owner and name already written on their people (spec 0007). The first person added
-- there gives the spelling; anyone there gives the kind: a founder makes it a startup, else an LP an LP,
-- else a co-investor an investor.
INSERT INTO "companies" ("user_id", "name", "kind")
SELECT DISTINCT ON (p."user_id", lower(btrim(p."company")))
  p."user_id",
  btrim(p."company"),
  (CASE
    WHEN bool_or('founder' = ANY (p."roles")) OVER w THEN 'startup'
    WHEN bool_or(p."roles" && ARRAY['prospective_lp', 'committed_lp']::"role"[]) OVER w THEN 'lp'
    WHEN bool_or('co_investor' = ANY (p."roles")) OVER w THEN 'investor'
    ELSE 'other'
  END)::"company_kind"
FROM "people" p
WHERE btrim(coalesce(p."company", '')) <> ''
WINDOW w AS (PARTITION BY p."user_id", lower(btrim(p."company")))
ORDER BY p."user_id", lower(btrim(p."company")), p."created_at", p."id";--> statement-breakpoint
UPDATE "people" p SET "company_id" = c."id", "company" = c."name"
FROM "companies" c
WHERE c."user_id" = p."user_id" AND lower(btrim(p."company")) = lower(c."name");
