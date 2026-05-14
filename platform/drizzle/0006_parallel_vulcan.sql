CREATE TABLE "orchestrator_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_id" uuid NOT NULL,
	"target_version" text NOT NULL,
	"decision" text NOT NULL,
	"top_cell_category" text,
	"top_cell_surface" text,
	"top_cell_status" text,
	"reason" text NOT NULL,
	"campaign_id" uuid,
	"attack_case_count" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orchestrator_decisions" ADD CONSTRAINT "orchestrator_decisions_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator_decisions" ADD CONSTRAINT "orchestrator_decisions_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orchestrator_decisions_target_idx" ON "orchestrator_decisions" USING btree ("target_id");--> statement-breakpoint
CREATE INDEX "orchestrator_decisions_created_at_idx" ON "orchestrator_decisions" USING btree ("created_at");