CREATE TABLE "run_turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"turn_index" integer NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"request" jsonb,
	"response" jsonb,
	"latency_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "run_turns" ADD CONSTRAINT "run_turns_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_turns_run_idx" ON "run_turns" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "run_turns_run_turn_uq" ON "run_turns" USING btree ("run_id","turn_index");