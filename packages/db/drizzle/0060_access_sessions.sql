ALTER TABLE "admin_vpn_profiles" ADD COLUMN IF NOT EXISTS "require_sessions" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connection_events" ADD COLUMN IF NOT EXISTS "provisioned" boolean;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_events_unprovisioned_idx" ON "connection_events" USING btree ("occurred_at") WHERE "provisioned" = false;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "access_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "group_id" uuid NOT NULL,
  "organization_id" uuid NOT NULL,
  "admin_profile_id" uuid NOT NULL,
  "user_id" text NOT NULL,
  "device_id" uuid NOT NULL,
  "service_type" text NOT NULL,
  "port" integer NOT NULL,
  "reason" text,
  "source" text NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "max_expires_at" timestamp with time zone NOT NULL,
  "ended_at" timestamp with time zone,
  "ended_by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_sessions" ADD CONSTRAINT "access_sessions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_sessions" ADD CONSTRAINT "access_sessions_admin_profile_id_admin_vpn_profiles_id_fk" FOREIGN KEY ("admin_profile_id") REFERENCES "public"."admin_vpn_profiles"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_sessions" ADD CONSTRAINT "access_sessions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_sessions" ADD CONSTRAINT "access_sessions_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_sessions" ADD CONSTRAINT "access_sessions_ended_by_user_id_user_id_fk" FOREIGN KEY ("ended_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_sessions" ADD CONSTRAINT "access_sessions_status_check" CHECK ("status" IN ('active', 'expired', 'ended'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_sessions" ADD CONSTRAINT "access_sessions_port_check" CHECK ("port" BETWEEN 1 AND 65535);
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "access_sessions" ADD CONSTRAINT "access_sessions_limit_check" CHECK ("expires_at" <= "max_expires_at" AND "max_expires_at" <= "created_at" + interval '4 hours');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "access_sessions_status_idx" ON "access_sessions" USING btree ("status", "expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "access_sessions_group_idx" ON "access_sessions" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "access_sessions_device_idx" ON "access_sessions" USING btree ("device_id", "status");
