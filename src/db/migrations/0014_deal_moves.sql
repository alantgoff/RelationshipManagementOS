CREATE TABLE "deal_moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"company_id" uuid NOT NULL,
	"stage" "deal_stage",
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deal_moves" ADD CONSTRAINT "deal_moves_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deal_moves_company_at_idx" ON "deal_moves" USING btree ("company_id","at");--> statement-breakpoint
-- The history starts from what is known: the stage each deal is at now.
INSERT INTO "deal_moves" ("user_id", "company_id", "stage", "at")
SELECT "user_id", "id", "deal_stage", "deal_stage_since" FROM "companies"
WHERE "deal_stage" IS NOT NULL AND "deal_stage_since" IS NOT NULL;
