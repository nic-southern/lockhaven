ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "screen_tunnel_mode" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "screen_tunnel" jsonb;--> statement-breakpoint
ALTER TABLE "devices" DROP CONSTRAINT IF EXISTS "devices_screen_tunnel_mode_check";--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_screen_tunnel_mode_check" CHECK ("screen_tunnel_mode" IN ('off', 'tunnel', 'local'));
