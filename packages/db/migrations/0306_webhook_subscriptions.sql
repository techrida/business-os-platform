-- 0306_webhook_subscriptions: the outside addresses an administrator asks Business OS to call when a domain event
-- happens (unit X-S04). One row per webhook, per legal entity. The signing secret is sealed with the field cipher
-- (context webhook_subscriptions:<id>); it and the url (which often carries a token, R-75) are redacted from the
-- audit trail. "Delete" sets deleted_at and keeps the row, so its deliveries stay linked. Tenant isolation: the
-- composite keys below and the tenant policy of 0300 (last statement). No row is created here: nothing is delivered
-- until an administrator adds a webhook.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."webhook_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"secret_ciphertext" bytea NOT NULL,
	"event_types" text[] NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"disabled_reason" text,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "webhook_subscriptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "webhook_subscriptions_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "webhook_subscriptions_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "webhook_subscriptions_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "webhook_subscriptions_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "webhook_subscriptions_status_check" CHECK ("status" in ('active', 'paused', 'disabled')),
	CONSTRAINT "webhook_subscriptions_url_check" CHECK ("url" like 'https://%'),
	CONSTRAINT "webhook_subscriptions_event_types_check" CHECK (cardinality("event_types") >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_subscriptions_tenant_org_name_unique" ON "app"."webhook_subscriptions" USING btree ("tenant_id","organization_id","name") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
SELECT audit.attach('app.webhook_subscriptions', ARRAY['secret_ciphertext', 'url']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.webhook_subscriptions');
