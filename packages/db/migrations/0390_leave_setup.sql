-- 0390_leave_setup (P7 unit H11): leave types, their dated rules (policies), leave years, the append-only balance
-- ledger and accrual runs. No row ships here; 0391 inserts the nine draft types. Names are mirrored in
-- src/schema/leave.ts. Days are numeric(6,2). Dated rows are inclusive at both ends.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."leave_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"paid" boolean DEFAULT true NOT NULL,
	"sensitive" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" uuid,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_types_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "leave_types_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_types_tenant_org_key_unique" UNIQUE("tenant_id", "organization_id", "key"),
	CONSTRAINT "leave_types_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "leave_types_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "leave_types_confirmed_by_user_fk" FOREIGN KEY ("tenant_id", "confirmed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "leave_types_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "leave_types_status_check" CHECK ("status" in ('draft', 'active', 'retired')),
	CONSTRAINT "leave_types_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "leave_types_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
	CONSTRAINT "leave_types_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "app"."leave_type_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"accrual_method" text DEFAULT 'none' NOT NULL,
	"accrual_days" numeric(6, 2),
	"max_balance_days" numeric(6, 2),
	"carry_forward_cap_days" numeric(6, 2),
	"carry_forward_expiry_months" integer,
	"eligibility" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence_after_days" integer,
	"max_consecutive_days" integer,
	"allow_half_day" boolean DEFAULT true NOT NULL,
	"allow_negative" boolean DEFAULT false NOT NULL,
	"negative_limit_days" numeric(6, 2),
	"count_non_working_days" boolean DEFAULT false NOT NULL,
	"payroll_impact" text DEFAULT 'none' NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" uuid,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_type_policies_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "leave_type_policies_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_type_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "leave_type_policies_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "leave_type_policies_leave_type_fk" FOREIGN KEY ("tenant_id", "organization_id", "leave_type_id") REFERENCES "app"."leave_types"("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_type_policies_confirmed_by_user_fk" FOREIGN KEY ("tenant_id", "confirmed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "leave_type_policies_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "leave_type_policies_accrual_method_check" CHECK ("accrual_method" in ('none', 'upfront_yearly', 'monthly')),
	CONSTRAINT "leave_type_policies_payroll_impact_check" CHECK ("payroll_impact" in ('none', 'unpaid_deduction')),
	CONSTRAINT "leave_type_policies_dates_check" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
	CONSTRAINT "leave_type_policies_numbers_check" CHECK (("accrual_days" IS NULL OR "accrual_days" >= 0) AND ("max_balance_days" IS NULL OR "max_balance_days" >= 0) AND ("carry_forward_cap_days" IS NULL OR "carry_forward_cap_days" >= 0) AND ("carry_forward_expiry_months" IS NULL OR "carry_forward_expiry_months" >= 0) AND ("evidence_after_days" IS NULL OR "evidence_after_days" >= 0) AND ("max_consecutive_days" IS NULL OR "max_consecutive_days" >= 0) AND ("negative_limit_days" IS NULL OR "negative_limit_days" >= 0)),
	CONSTRAINT "leave_type_policies_negative_check" CHECK ("allow_negative" OR "negative_limit_days" IS NULL),
	CONSTRAINT "leave_type_policies_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "app"."leave_type_policies" ADD CONSTRAINT "leave_type_policies_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, "leave_type_id" WITH =, daterange("effective_from", "effective_to", '[]') WITH &&);
--> statement-breakpoint
CREATE TABLE "app"."leave_years" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"label" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"basis" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_years_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "leave_years_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_years_tenant_org_label_unique" UNIQUE("tenant_id", "organization_id", "label"),
	CONSTRAINT "leave_years_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "leave_years_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "leave_years_closed_by_user_fk" FOREIGN KEY ("tenant_id", "closed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "leave_years_basis_check" CHECK ("basis" in ('fiscal_year', 'bs_calendar_year')),
	CONSTRAINT "leave_years_status_check" CHECK ("status" in ('open', 'closed')),
	CONSTRAINT "leave_years_dates_check" CHECK ("end_date" > "start_date"),
	CONSTRAINT "leave_years_closed_check" CHECK (("status" = 'closed') = ("closed_at" IS NOT NULL)),
	CONSTRAINT "leave_years_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "app"."leave_years" ADD CONSTRAINT "leave_years_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&);
--> statement-breakpoint
CREATE TABLE "app"."leave_balance_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"leave_year_id" uuid NOT NULL,
	"entry_kind" text NOT NULL,
	"days" numeric(6, 2) NOT NULL,
	"effective_date" date NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_balance_entries_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "leave_balance_entries_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_balance_entries_source_unique" UNIQUE("tenant_id", "organization_id", "employee_id", "leave_type_id", "leave_year_id", "entry_kind", "source_type", "source_id"),
	CONSTRAINT "leave_balance_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "leave_balance_entries_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "leave_balance_entries_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_balance_entries_leave_type_fk" FOREIGN KEY ("tenant_id", "organization_id", "leave_type_id") REFERENCES "app"."leave_types"("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_balance_entries_leave_year_fk" FOREIGN KEY ("tenant_id", "organization_id", "leave_year_id") REFERENCES "app"."leave_years"("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_balance_entries_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "leave_balance_entries_entry_kind_check" CHECK ("entry_kind" in ('opening', 'accrual', 'taken', 'returned', 'carry_forward', 'expiry', 'adjustment', 'comp_credit')),
	CONSTRAINT "leave_balance_entries_source_type_check" CHECK ("source_type" in ('leave_request', 'leave_accrual_run', 'leave_year', 'manual')),
	CONSTRAINT "leave_balance_entries_sign_check" CHECK (("entry_kind" in ('taken', 'expiry') AND "days" < 0) OR ("entry_kind" in ('accrual', 'returned', 'carry_forward', 'comp_credit') AND "days" > 0) OR ("entry_kind" in ('opening', 'adjustment') AND "days" <> 0))
);
--> statement-breakpoint
CREATE INDEX "leave_balance_entries_tenant_org_employee_type_year_idx" ON "app"."leave_balance_entries" USING btree ("tenant_id", "organization_id", "employee_id", "leave_type_id", "leave_year_id");
--> statement-breakpoint
CREATE TRIGGER "leave_balance_entries_append_only" BEFORE UPDATE OR DELETE ON "app"."leave_balance_entries" FOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();
--> statement-breakpoint
CREATE TABLE "app"."leave_accrual_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"employees_count" integer DEFAULT 0 NOT NULL,
	"ran_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ran_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_accrual_runs_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "leave_accrual_runs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_accrual_runs_tenant_org_period_unique" UNIQUE("tenant_id", "organization_id", "period_start", "period_end"),
	CONSTRAINT "leave_accrual_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "leave_accrual_runs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "leave_accrual_runs_ran_by_user_fk" FOREIGN KEY ("tenant_id", "ran_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "leave_accrual_runs_status_check" CHECK ("status" in ('running', 'completed')),
	CONSTRAINT "leave_accrual_runs_dates_check" CHECK ("period_end" >= "period_start")
);
--> statement-breakpoint
SELECT audit.attach('app.leave_types');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.leave_types');
--> statement-breakpoint
SELECT audit.attach('app.leave_type_policies');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.leave_type_policies');
--> statement-breakpoint
SELECT audit.attach('app.leave_years');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.leave_years');
--> statement-breakpoint
SELECT audit.attach('app.leave_balance_entries');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.leave_balance_entries');
--> statement-breakpoint
SELECT audit.attach('app.leave_accrual_runs');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.leave_accrual_runs');
