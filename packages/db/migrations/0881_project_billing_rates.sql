-- 0881_project_billing_rates (P7 unit C22): agreed hourly rates for a project, for one person (user_id) or for
-- anyone on it (user_id NULL), in a currency, over a date range. Two ranges of one (project, person) never overlap;
-- a NULL person is its own key. A rate is never edited: it is ended (effective_to, end_reason) and a new one added.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."project_billing_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid,
	"role_label" text,
	"currency" char(3) NOT NULL,
	"hourly_rate" numeric(18, 6) NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"end_reason" text,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_billing_rates_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_billing_rates_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_billing_rates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_billing_rates_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_billing_rates_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_billing_rates_user_fk" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_billing_rates_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_billing_rates_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "project_billing_rates_hourly_rate_check" CHECK ("hourly_rate" > 0),
	CONSTRAINT "project_billing_rates_dates_check" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
	CONSTRAINT "project_billing_rates_role_label_check" CHECK ("role_label" IS NULL OR length(btrim("role_label")) BETWEEN 1 AND 120),
	CONSTRAINT "project_billing_rates_end_reason_check" CHECK ("end_reason" IS NULL OR length(btrim("end_reason")) BETWEEN 1 AND 500),
	CONSTRAINT "project_billing_rates_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "app"."project_billing_rates" ADD CONSTRAINT "project_billing_rates_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "project_id" WITH =, coalesce("user_id", '00000000-0000-0000-0000-000000000000'::uuid) WITH =, daterange("effective_from", "effective_to", '[]') WITH &&);
--> statement-breakpoint
CREATE INDEX "project_billing_rates_tenant_org_project_idx" ON "app"."project_billing_rates" USING btree ("tenant_id", "organization_id", "project_id");
--> statement-breakpoint
SELECT audit.attach('app.project_billing_rates');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.project_billing_rates');
