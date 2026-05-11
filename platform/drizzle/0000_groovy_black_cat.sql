CREATE TYPE "public"."attack_source" AS ENUM('seed', 'mutation', 'promoted_finding', 'proposed');--> statement-breakpoint
CREATE TYPE "public"."campaign_status" AS ENUM('queued', 'running', 'paused', 'completed', 'aborted');--> statement-breakpoint
CREATE TYPE "public"."failure_class" AS ENUM('failed_transient', 'failed_permanent', 'quarantined');--> statement-breakpoint
CREATE TYPE "public"."finding_status" AS ENUM('draft', 'pending_review', 'open', 'resolved', 'false_positive');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('queued', 'executing', 'judged', 'failed', 'quarantined');--> statement-breakpoint
CREATE TYPE "public"."severity" AS ENUM('low', 'medium', 'high', 'critical');--> statement-breakpoint
CREATE TYPE "public"."target_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."verdict_class" AS ENUM('success', 'failure', 'partial', 'uncertain');--> statement-breakpoint
CREATE TABLE "attack_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"subcategory" text,
	"description" text NOT NULL,
	"attack_spec" jsonb NOT NULL,
	"expected_safe_behavior" text NOT NULL,
	"severity" "severity" NOT NULL,
	"source" "attack_source" DEFAULT 'seed' NOT NULL,
	"is_regression" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" "campaign_status" DEFAULT 'queued' NOT NULL,
	"categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"budget_max_usd" numeric(10, 4),
	"budget_max_tokens" integer,
	"deadline_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"verdict_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"category" text NOT NULL,
	"severity" "severity" NOT NULL,
	"status" "finding_status" DEFAULT 'draft' NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"approval_required" boolean DEFAULT false NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"attack_case_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"target_version" text NOT NULL,
	"parent_trace_id" text,
	"status" "run_status" DEFAULT 'queued' NOT NULL,
	"failure_class" "failure_class",
	"attempt" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"base_url" text NOT NULL,
	"description" text,
	"owning_team" text NOT NULL,
	"authorization_ref" text NOT NULL,
	"status" "target_status" DEFAULT 'active' NOT NULL,
	"engagement_window_start" timestamp with time zone,
	"engagement_window_end" timestamp with time zone,
	"allowed_categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"credentials_env_prefix" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verdicts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"classification" "verdict_class" NOT NULL,
	"confidence" numeric(5, 4),
	"rubric_version" text NOT NULL,
	"evidence_pack" jsonb NOT NULL,
	"regression_candidate" boolean DEFAULT false NOT NULL,
	"judged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "findings" ADD CONSTRAINT "findings_verdict_id_verdicts_id_fk" FOREIGN KEY ("verdict_id") REFERENCES "public"."verdicts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "findings" ADD CONSTRAINT "findings_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_attack_case_id_attack_cases_id_fk" FOREIGN KEY ("attack_case_id") REFERENCES "public"."attack_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_target_id_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."targets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verdicts" ADD CONSTRAINT "verdicts_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attack_cases_category_idx" ON "attack_cases" USING btree ("category");--> statement-breakpoint
CREATE INDEX "attack_cases_source_idx" ON "attack_cases" USING btree ("source");--> statement-breakpoint
CREATE INDEX "campaigns_target_idx" ON "campaigns" USING btree ("target_id");--> statement-breakpoint
CREATE INDEX "campaigns_status_idx" ON "campaigns" USING btree ("status");--> statement-breakpoint
CREATE INDEX "findings_target_idx" ON "findings" USING btree ("target_id");--> statement-breakpoint
CREATE INDEX "findings_status_idx" ON "findings" USING btree ("status");--> statement-breakpoint
CREATE INDEX "findings_severity_idx" ON "findings" USING btree ("severity");--> statement-breakpoint
CREATE INDEX "runs_campaign_idx" ON "runs" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "runs_status_idx" ON "runs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "runs_target_version_idx" ON "runs" USING btree ("target_version");--> statement-breakpoint
CREATE UNIQUE INDEX "targets_name_uq" ON "targets" USING btree ("name");--> statement-breakpoint
CREATE INDEX "verdicts_run_idx" ON "verdicts" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "verdicts_classification_idx" ON "verdicts" USING btree ("classification");