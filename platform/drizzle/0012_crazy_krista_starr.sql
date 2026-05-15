ALTER TABLE "attack_cases" ADD COLUMN "parent_case_id" uuid;--> statement-breakpoint
CREATE INDEX "attack_cases_parent_idx" ON "attack_cases" USING btree ("parent_case_id");