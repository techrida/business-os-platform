-- 0930_sales_order_recurrences (P7 unit C21): recurring orders. One recurrence per order describes the current term
-- (how often, how much, how many periods, from which day); its periods are ordinary 'date' schedule lines with a
-- planned_date, made billable by the billing-dates job (C20). quotation_versions.recurrence carries the box from the
-- quotation; it exists exactly when billing_mode = 'recurring' (C22's column) and is frozen by its own trigger (CH-40).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."sales_order_recurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"sales_order_id" uuid NOT NULL,
	"frequency" text NOT NULL,
	"calendar" text NOT NULL,
	"bill_timing" text NOT NULL,
	"period_amount" numeric(18, 2) NOT NULL,
	"term_periods" integer NOT NULL,
	"first_period_start" date NOT NULL,
	"renewal_mode" text DEFAULT 'notify' NOT NULL,
	"renewal_notice_days" integer DEFAULT 30 NOT NULL,
	"renewal_notified_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_order_recurrences_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "sales_order_recurrences_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "sales_order_recurrences_order_unique" UNIQUE("tenant_id", "organization_id", "sales_order_id"),
	CONSTRAINT "sales_order_recurrences_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "sales_order_recurrences_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "sales_order_recurrences_sales_order_fk" FOREIGN KEY ("tenant_id", "organization_id", "sales_order_id") REFERENCES "app"."sales_orders"("tenant_id", "organization_id", "id"),
	CONSTRAINT "sales_order_recurrences_frequency_check" CHECK ("frequency" in ('monthly', 'quarterly', 'half_yearly', 'yearly')),
	CONSTRAINT "sales_order_recurrences_calendar_check" CHECK ("calendar" in ('bs', 'ad')),
	CONSTRAINT "sales_order_recurrences_bill_timing_check" CHECK ("bill_timing" in ('advance', 'arrears')),
	CONSTRAINT "sales_order_recurrences_period_amount_check" CHECK ("period_amount" > 0),
	CONSTRAINT "sales_order_recurrences_term_periods_check" CHECK ("term_periods" BETWEEN 1 AND 60),
	CONSTRAINT "sales_order_recurrences_renewal_mode_check" CHECK ("renewal_mode" in ('none', 'notify', 'extend')),
	CONSTRAINT "sales_order_recurrences_renewal_notice_days_check" CHECK ("renewal_notice_days" BETWEEN 0 AND 365),
	CONSTRAINT "sales_order_recurrences_status_check" CHECK ("status" in ('active', 'ended')),
	CONSTRAINT "sales_order_recurrences_ended_check" CHECK (("status" = 'ended') = ("ended_at" IS NOT NULL AND "end_reason" IS NOT NULL)),
	CONSTRAINT "sales_order_recurrences_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
SELECT audit.attach('app.sales_order_recurrences');
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD COLUMN "recurrence" jsonb;
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD CONSTRAINT "quotation_versions_recurrence_check" CHECK (("billing_mode" = 'recurring') = ("recurrence" IS NOT NULL));
--> statement-breakpoint
CREATE FUNCTION "app"."quotation_versions_recurrence_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF OLD."status" IN ('draft', 'returned') THEN
		RETURN NEW;
	END IF;
	IF NEW."recurrence" IS DISTINCT FROM OLD."recurrence" THEN
		RAISE EXCEPTION 'quotation version %: the recurrence is frozen once the version leaves draft', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'quotation_versions_recurrence_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."quotation_versions_recurrence_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "quotation_versions_recurrence_guard" BEFORE UPDATE ON "app"."quotation_versions"
FOR EACH ROW EXECUTE FUNCTION "app"."quotation_versions_recurrence_guard"();
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.sales_order_recurrences');
