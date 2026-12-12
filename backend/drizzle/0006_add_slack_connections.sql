CREATE TABLE "slack_connections" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"encrypted_url" text NOT NULL,
	"state" varchar(20) DEFAULT 'configured' NOT NULL,
	"verified_at" timestamp with time zone,
	CONSTRAINT "slack_connection_state_valid" CHECK (("slack_connections"."state" = 'configured' and "slack_connections"."verified_at" is null)
    or ("slack_connections"."state" = 'verified' and "slack_connections"."verified_at" is not null) or "slack_connections"."state" = 'needs-attention')
);
--> statement-breakpoint
ALTER TABLE "slack_connections" ADD CONSTRAINT "slack_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;