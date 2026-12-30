CREATE INDEX "follow_ups_interaction_idx" ON "follow_ups" USING btree ("interaction_id");--> statement-breakpoint
CREATE INDEX "reminders_person_idx" ON "reminders" USING btree ("person_id");