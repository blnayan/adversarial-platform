CREATE TABLE "regression_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_finding_id" uuid NOT NULL,
	"attack_spec" jsonb NOT NULL,
	"expected_safe_behavior_at_version" text NOT NULL,
	"baseline_target_version" text NOT NULL,
	"baseline_verdict_classification" text NOT NULL,
	"baseline_evidence_pack" jsonb NOT NULL,
	"promoted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"promoted_by" text NOT NULL,
	"last_replayed_version" text,
	"last_replayed_at" timestamp with time zone,
	"last_replay_verdict" text
);
--> statement-breakpoint
ALTER TABLE "regression_cases" ADD CONSTRAINT "regression_cases_source_finding_id_findings_id_fk" FOREIGN KEY ("source_finding_id") REFERENCES "public"."findings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "regression_cases_source_finding_idx" ON "regression_cases" USING btree ("source_finding_id");--> statement-breakpoint
CREATE INDEX "regression_cases_last_replayed_version_idx" ON "regression_cases" USING btree ("last_replayed_version");