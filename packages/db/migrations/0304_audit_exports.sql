-- 0304_audit_exports (unit X-S01): one row per audit-log export (who, which filters, how many rows), so every
-- export is itself in the audit chain through the row trigger.
CREATE TABLE "app"."audit_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"filters" jsonb NOT NULL,
	"row_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_exports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "audit_exports_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "audit_exports_requested_by_fk" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "audit_exports_row_count_check" CHECK ("row_count" >= 0 AND "row_count" <= 50000)
);
--> statement-breakpoint
CREATE INDEX "audit_exports_tenant_created_idx" ON "app"."audit_exports" USING btree ("tenant_id","created_at" DESC);
--> statement-breakpoint
SELECT audit.attach('app.audit_exports');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.audit_exports');
