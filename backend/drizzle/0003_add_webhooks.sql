CREATE TYPE "public"."webhook_delivery_state" AS ENUM('claimed', 'rejected', 'success', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"webhook_id" uuid NOT NULL,
	"delivery_id" varchar(64) NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"state" "webhook_delivery_state" DEFAULT 'claimed' NOT NULL,
	"execution_id" uuid
);
--> statement-breakpoint
CREATE TABLE "webhook_registrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"workflow_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"event_type" varchar(64) NOT NULL,
	"fields" jsonb NOT NULL,
	"max_body_bytes" integer NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_registrations_workflow_id_unique" UNIQUE("workflow_id"),
	CONSTRAINT "webhook_body_limit_check" CHECK ("webhook_registrations"."max_body_bytes" between 32 and 65536),
	CONSTRAINT "webhook_fields_object_check" CHECK (jsonb_typeof("webhook_registrations"."fields") = 'object')
);
--> statement-breakpoint
CREATE TABLE "webhook_signing_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"webhook_id" uuid NOT NULL,
	"encrypted_secret" text NOT NULL,
	"active_from" timestamp with time zone NOT NULL,
	"verify_until" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_webhook_registrations_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhook_registrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workflows_id_owner_unique" ON "workflows" USING btree ("id","user_id");--> statement-breakpoint
ALTER TABLE "webhook_registrations" ADD CONSTRAINT "webhook_registration_workflow_owner_fk" FOREIGN KEY ("workflow_id","user_id") REFERENCES "public"."workflows"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_signing_keys" ADD CONSTRAINT "webhook_signing_keys_webhook_id_webhook_registrations_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhook_registrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_deliveries_dedupe_idx" ON "webhook_deliveries" USING btree ("webhook_id","delivery_id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_expiry_idx" ON "webhook_deliveries" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_execution_idx" ON "webhook_deliveries" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "webhook_registrations_owner_idx" ON "webhook_registrations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "webhook_signing_keys_registration_idx" ON "webhook_signing_keys" USING btree ("webhook_id");
