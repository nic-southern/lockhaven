ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "approve_app_sessions" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_approvals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
  "kind" text NOT NULL,
  "service_type" text NOT NULL,
  "device_ids" uuid[] NOT NULL,
  "device_names" text[] NOT NULL,
  "admin_profile_id" uuid NOT NULL REFERENCES "admin_vpn_profiles"("id") ON DELETE cascade,
  "minutes" integer NOT NULL,
  "reason" text,
  "group_id" uuid,
  "status" text DEFAULT 'pending' NOT NULL,
  "message" text,
  "expires_at" timestamp with time zone NOT NULL,
  "decided_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "session_approvals_kind_check" CHECK ("kind" IN ('start', 'extend')),
  CONSTRAINT "session_approvals_status_check" CHECK ("status" IN ('pending', 'approved', 'done', 'denied', 'expired', 'failed'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_approvals_user_idx" ON "session_approvals" USING btree ("user_id", "status", "expires_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "approval_listeners" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
  "token_hash" text NOT NULL UNIQUE,
  "label" text NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "approval_listeners_user_idx" ON "approval_listeners" USING btree ("user_id");
