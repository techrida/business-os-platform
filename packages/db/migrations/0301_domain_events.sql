-- 0301_domain_events: the log of domain events for outside systems (unit X-S03). One row per event, written by
-- EventsService.publish inside the business transaction, so it commits or rolls back with the change it describes.
-- Rows are append-only (the trigger function of 0019). The table is a log: it is on the check-audit allowlist and has
-- no audit trigger. Tenant isolation: the composite keys below and the tenant policy of 0300 (last statement).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."domain_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"type" text NOT NULL,
	"type_version" integer DEFAULT 1 NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"correlation_id" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "domain_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "domain_events_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "domain_events_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "domain_events_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "domain_events_actor_kind_check" CHECK ("actor_kind" in ('user', 'system', 'zitadel', 'seed', 'machine')),
	CONSTRAINT "domain_events_type_version_check" CHECK ("type_version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "domain_events_tenant_occurred_idx" ON "app"."domain_events" USING btree ("tenant_id","occurred_at");
--> statement-breakpoint
CREATE INDEX "domain_events_tenant_type_occurred_idx" ON "app"."domain_events" USING btree ("tenant_id","type","occurred_at");
--> statement-breakpoint
CREATE TRIGGER "domain_events_append_only" BEFORE UPDATE OR DELETE ON "app"."domain_events"
FOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.domain_events');
