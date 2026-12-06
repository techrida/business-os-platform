-- 0308_integration_connections (P7 unit X-S06): one configured connection of a legal entity to an outside
-- system through a registered adapter. Credentials are stored sealed by FieldCipher and never leave the
-- server. The runtime counters (failures in a row, last success, last error, sync cursor) change on every
-- call, so the audit trail ignores them; a status change is still audited.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."integration_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"adapter_key" text NOT NULL,
	"name" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"credentials_ciphertext" bytea,
	"status" text DEFAULT 'draft' NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"sync_cursor" jsonb,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_connections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "integration_connections_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "integration_connections_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "integration_connections_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "integration_connections_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "integration_connections_tenant_org_adapter_name_unique" UNIQUE("tenant_id", "organization_id", "adapter_key", "name"),
	CONSTRAINT "integration_connections_status_check" CHECK ("status" in ('draft', 'active', 'error', 'disabled'))
);
--> statement-breakpoint
SELECT audit.attach('app.integration_connections', ARRAY['credentials_ciphertext'], ARRAY['consecutive_failures', 'last_ok_at', 'last_error', 'sync_cursor']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.integration_connections');
