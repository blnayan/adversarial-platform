ALTER TYPE "public"."run_status" ADD VALUE 'awaiting_judge' BEFORE 'judged';--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "request" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "response" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "latency_ms" integer;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "error_message" text;