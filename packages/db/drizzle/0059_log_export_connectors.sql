CREATE TABLE IF NOT EXISTS "log_export_connectors" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "name" text NOT NULL,
  "type" text NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "streams" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "min_severity" text DEFAULT 'info' NOT NULL,
  "include_hub_events" boolean DEFAULT false NOT NULL,
  "last_exported_at" timestamp with time zone,
  "last_error" text,
  "last_error_at" timestamp with time zone,
  "consecutive_failures" integer DEFAULT 0 NOT NULL,
  "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
  "exported_records" bigint DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "log_export_connectors" ADD CONSTRAINT "log_export_connectors_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "log_export_connectors_organization_idx" ON "log_export_connectors" USING btree ("organization_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "log_export_cursors" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "connector_id" uuid NOT NULL,
  "source" text NOT NULL,
  "cursor_at" timestamp with time zone NOT NULL,
  "cursor_id" uuid,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "log_export_cursors" ADD CONSTRAINT "log_export_cursors_connector_id_log_export_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."log_export_connectors"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "log_export_cursors_connector_source_idx" ON "log_export_cursors" USING btree ("connector_id","source");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_events_organization_created_idx" ON "connection_events" USING btree ("organization_id","created_at");
