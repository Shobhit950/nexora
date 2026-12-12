CREATE TYPE "public"."webhook_provider" AS ENUM('nexora', 'tally');--> statement-breakpoint
ALTER TABLE "webhook_registrations" ADD COLUMN "provider" "webhook_provider" DEFAULT 'nexora' NOT NULL;--> statement-breakpoint
ALTER TABLE "webhook_registrations" ADD COLUMN "tally_config" jsonb;--> statement-breakpoint
ALTER TABLE "webhook_registrations" ADD CONSTRAINT "webhook_provider_config_check" CHECK (
    ("webhook_registrations"."provider" = 'nexora' and "webhook_registrations"."tally_config" is null)
    or ("webhook_registrations"."provider" = 'tally' and "webhook_registrations"."tally_config" is not null and jsonb_typeof("webhook_registrations"."tally_config") = 'object')
  );