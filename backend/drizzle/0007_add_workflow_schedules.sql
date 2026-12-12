CREATE TYPE "public"."execution_source" AS ENUM('manual', 'webhook', 'schedule');--> statement-breakpoint
CREATE TYPE "public"."schedule_occurrence_state" AS ENUM('claimed', 'running', 'finished', 'abandoned');--> statement-breakpoint
CREATE TABLE "schedule_occurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schedule_id" uuid NOT NULL,
	"revision" uuid NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"state" "schedule_occurrence_state" DEFAULT 'claimed' NOT NULL,
	"execution_id" uuid,
	CONSTRAINT "schedule_occurrences_execution_id_unique" UNIQUE("execution_id")
);
--> statement-breakpoint
CREATE TABLE "workflow_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workflow_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_schedules_workflow_id_unique" UNIQUE("workflow_id"),
	CONSTRAINT "workflow_schedules_next_run_valid" CHECK ("workflow_schedules"."enabled" = ("workflow_schedules"."next_run_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN "source" "execution_source" DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "schedule_occurrences" ADD CONSTRAINT "schedule_occurrences_schedule_id_workflow_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."workflow_schedules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_occurrences" ADD CONSTRAINT "schedule_occurrences_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_schedules" ADD CONSTRAINT "workflow_schedules_owner_fk" FOREIGN KEY ("workflow_id","user_id") REFERENCES "public"."workflows"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_occurrences_identity_idx" ON "schedule_occurrences" USING btree ("schedule_id","revision","scheduled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_occurrences_in_flight_idx" ON "schedule_occurrences" USING btree ("schedule_id") WHERE "schedule_occurrences"."state" in ('claimed', 'running');--> statement-breakpoint
CREATE INDEX "schedule_occurrences_recovery_idx" ON "schedule_occurrences" USING btree ("lease_until","id") WHERE "schedule_occurrences"."state" in ('claimed', 'running');--> statement-breakpoint
CREATE INDEX "workflow_schedules_due_idx" ON "workflow_schedules" USING btree ("next_run_at","id") WHERE "workflow_schedules"."enabled" = true;--> statement-breakpoint
CREATE INDEX "workflow_schedules_owner_idx" ON "workflow_schedules" USING btree ("user_id");--> statement-breakpoint
-- Restore the source for webhook history created before the source column existed.
UPDATE "executions" AS e SET "source" = 'webhook'
FROM "execution_steps" AS s
WHERE s."execution_id" = e."id" AND s."step_order" = 0 AND s."node_type" = 'webhookTrigger';--> statement-breakpoint
UPDATE "executions" AS e SET "source" = 'webhook'
FROM "webhook_deliveries" AS d
WHERE d."execution_id" = e."id" AND e."source" = 'manual';
