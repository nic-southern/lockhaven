CREATE TABLE IF NOT EXISTS "device_join_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"secret_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"hostname" text NOT NULL,
	"os_family" text NOT NULL,
	"os_version" text NOT NULL,
	"architecture" text NOT NULL,
	"serial_number" text NOT NULL,
	"manufacturer" text,
	"model" text,
	"agent_version" text,
	"service_types" jsonb NOT NULL,
	"request_ip" text,
	"display_name" text,
	"replaces_device_id" uuid REFERENCES "devices"("id") ON DELETE cascade,
	"device_id" uuid REFERENCES "devices"("id") ON DELETE set null,
	"decided_by_user_id" text REFERENCES "user"("id") ON DELETE set null,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_join_requests_code_unique" UNIQUE("code"),
	CONSTRAINT "device_join_requests_secret_hash_unique" UNIQUE("secret_hash")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_join_requests_expires_idx" ON "device_join_requests" ("expires_at");--> statement-breakpoint
ALTER TABLE "enrollment_tokens" ADD COLUMN IF NOT EXISTS "join_request_id" uuid UNIQUE REFERENCES "device_join_requests"("id") ON DELETE cascade;
