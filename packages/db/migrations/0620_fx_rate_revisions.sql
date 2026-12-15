-- 0620_fx_rate_revisions (P7 unit F22): a saved exchange rate can be corrected through the fx_rate_correction
-- workflow. The corrected rate is a new fx_rates row with revision + 1 and the old row gets superseded_at, so the
-- current rate of a day is the row whose superseded_at is null. fx_rate_corrections holds the waiting request.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."fx_rates" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."fx_rates" ADD COLUMN "superseded_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app"."fx_rates" DROP CONSTRAINT "fx_rates_tenant_currency_date_unique";
--> statement-breakpoint
ALTER TABLE "app"."fx_rates" ADD CONSTRAINT "fx_rates_tenant_currency_date_revision_unique" UNIQUE("tenant_id", "currency", "rate_date", "revision");
--> statement-breakpoint
ALTER TABLE "app"."fx_rates" ADD CONSTRAINT "fx_rates_tenant_id_unique" UNIQUE("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."fx_rates" ADD CONSTRAINT "fx_rates_revision_check" CHECK ("revision" >= 1);
--> statement-breakpoint
CREATE UNIQUE INDEX "fx_rates_tenant_currency_date_current_unique" ON "app"."fx_rates" USING btree ("tenant_id","currency","rate_date") WHERE "superseded_at" IS NULL;
--> statement-breakpoint
CREATE TABLE "app"."fx_rate_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"fx_rate_id" uuid NOT NULL,
	"new_rate_npr" numeric(18, 6) NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending_approval' NOT NULL,
	"approval_request_id" uuid,
	"requested_by" uuid NOT NULL,
	"applied_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fx_rate_corrections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "fx_rate_corrections_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "fx_rate_corrections_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "fx_rate_corrections_fx_rate_fk" FOREIGN KEY ("tenant_id", "fx_rate_id") REFERENCES "app"."fx_rates"("tenant_id", "id"),
	CONSTRAINT "fx_rate_corrections_status_check" CHECK ("status" in ('pending_approval', 'applied', 'rejected')),
	CONSTRAINT "fx_rate_corrections_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fx_rate_corrections_requested_by_user_fk" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "fx_rate_corrections_version_check" CHECK ("version" >= 1),
	CONSTRAINT "fx_rate_corrections_new_rate_check" CHECK ("new_rate_npr" > 0),
	CONSTRAINT "fx_rate_corrections_reason_check" CHECK (btrim("reason") <> ''),
	CONSTRAINT "fx_rate_corrections_applied_check" CHECK (("status" = 'applied') = ("applied_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "fx_rate_corrections_tenant_org_status_idx" ON "app"."fx_rate_corrections" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
CREATE UNIQUE INDEX "fx_rate_corrections_tenant_rate_pending_unique" ON "app"."fx_rate_corrections" USING btree ("tenant_id","fx_rate_id") WHERE "status" = 'pending_approval';
--> statement-breakpoint
SELECT audit.attach('app.fx_rate_corrections');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.fx_rate_corrections');
