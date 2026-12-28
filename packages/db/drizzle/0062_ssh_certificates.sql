ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "ssh_certificate_enrollment" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "ssh_certificates_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "ssh_certificate_status" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "ssh_certificate_detail" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "ssh_certificate_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_releases" ADD COLUMN IF NOT EXISTS "signature" text;
