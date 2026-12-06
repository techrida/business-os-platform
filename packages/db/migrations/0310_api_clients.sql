-- 0310_api_clients (P7 unit X-S08): one row per API client, a ZITADEL service account another system uses to
-- call the public API. The row says which permission keys the machine may use and how many requests it may make.
-- last_used_at changes on use, so the audit trail ignores it. The audit actor kind gains 'machine' (the actor id is
-- the machine's app.users id). The widened CHECK is added NOT VALID: every existing row satisfies it by definition,
-- and skipping the scan keeps the lock on audit.audit_events short.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."api_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"permission_keys" text[] NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"requests_per_minute" integer DEFAULT 60 NOT NULL,
	"requests_per_day" integer DEFAULT 10000 NOT NULL,
	"created_by" uuid NOT NULL,
	"revoked_by" uuid,
	"revoked_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_clients_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "api_clients_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "api_clients_user_fk" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "api_clients_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "api_clients_revoked_by_fk" FOREIGN KEY ("tenant_id", "revoked_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "api_clients_tenant_user_unique" UNIQUE("tenant_id", "user_id"),
	CONSTRAINT "api_clients_status_check" CHECK ("status" in ('active', 'revoked', 'expired')),
	CONSTRAINT "api_clients_limits_check" CHECK ("requests_per_minute" >= 1 AND "requests_per_day" >= 1)
);
--> statement-breakpoint
SELECT audit.attach('app.api_clients', '{}', ARRAY['last_used_at']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.api_clients');
--> statement-breakpoint
ALTER TABLE "audit"."audit_events" DROP CONSTRAINT "audit_events_actor_kind_check";
--> statement-breakpoint
ALTER TABLE "audit"."audit_events" ADD CONSTRAINT "audit_events_actor_kind_check" CHECK ("actor_kind" in ('user', 'system', 'zitadel', 'seed', 'machine')) NOT VALID;
