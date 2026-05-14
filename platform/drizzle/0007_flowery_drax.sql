ALTER TYPE "public"."agent_role" ADD VALUE 'red_team_planner' BEFORE 'judge_rubric';--> statement-breakpoint
CREATE TABLE "campaign_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"model" text NOT NULL,
	"brief" text NOT NULL,
	"categories_to_hit" jsonb NOT NULL,
	"per_category_budget" jsonb NOT NULL,
	"seed_cases_to_mutate" jsonb NOT NULL,
	"mutation_depth" integer NOT NULL,
	"rationale" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "campaign_plans" ADD CONSTRAINT "campaign_plans_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_plans_campaign_uq" ON "campaign_plans" USING btree ("campaign_id");