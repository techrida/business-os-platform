-- 0650_payroll_runs (P7 unit F30): payroll runs (one row per run version), the payslips and payslip lines a run
-- writes, and the problems a calculation found. Amounts are redacted in audit rows. Also the guard that freezes a
-- payroll component version once a locked run used it. Writes no row.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."payroll_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"fiscal_period_id" uuid NOT NULL,
	"run_version" integer DEFAULT 1 NOT NULL,
	"kind" text NOT NULL,
	"is_trial" boolean NOT NULL,
	"input_register_id" uuid NOT NULL,
	"input_register_version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"totals" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"config_hash" text,
	"approval_request_id" uuid,
	"prepared_by" uuid NOT NULL,
	"calculated_at" timestamp with time zone,
	"locked_at" timestamp with time zone,
	"superseded_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payroll_runs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payroll_runs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_runs_fiscal_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "fiscal_period_id") REFERENCES "app"."fiscal_periods"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_runs_kind_check" CHECK ("kind" in ('regular', 'off_cycle')),
	CONSTRAINT "payroll_runs_input_register_fk" FOREIGN KEY ("tenant_id", "organization_id", "input_register_id") REFERENCES "app"."payroll_input_registers"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_runs_status_check" CHECK ("status" in ('draft', 'calculated', 'pending_approval', 'locked', 'superseded', 'cancelled')),
	CONSTRAINT "payroll_runs_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_runs_prepared_by_user_fk" FOREIGN KEY ("tenant_id", "prepared_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payroll_runs_version_check" CHECK ("version" >= 1),
	CONSTRAINT "payroll_runs_tenant_org_period_kind_version_unique" UNIQUE("tenant_id", "organization_id", "fiscal_period_id", "kind", "run_version"),
	CONSTRAINT "payroll_runs_run_version_check" CHECK ("run_version" >= 1),
	CONSTRAINT "payroll_runs_locked_check" CHECK (("status" in ('locked', 'superseded')) = ("locked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_runs_tenant_org_period_kind_live_unique" ON "app"."payroll_runs" USING btree ("tenant_id", "organization_id", "fiscal_period_id", "kind") WHERE "status" not in ('cancelled', 'superseded');
--> statement-breakpoint
SELECT audit.attach('app.payroll_runs', ARRAY['totals']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payroll_runs');
--> statement-breakpoint
CREATE TABLE "app"."payslips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"gross" numeric(18, 2) NOT NULL,
	"deductions" numeric(18, 2) NOT NULL,
	"net" numeric(18, 2) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payslips_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payslips_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payslips_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payslips_run_fk" FOREIGN KEY ("tenant_id", "organization_id", "run_id") REFERENCES "app"."payroll_runs"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payslips_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payslips_status_check" CHECK ("status" in ('draft', 'final')),
	CONSTRAINT "payslips_tenant_run_employee_unique" UNIQUE("tenant_id", "run_id", "employee_id"),
	CONSTRAINT "payslips_amounts_check" CHECK ("net" = "gross" - "deductions")
);
--> statement-breakpoint
CREATE INDEX "payslips_tenant_org_employee_idx" ON "app"."payslips" USING btree ("tenant_id", "organization_id", "employee_id");
--> statement-breakpoint
SELECT audit.attach('app.payslips', ARRAY['gross', 'deductions', 'net']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payslips');
--> statement-breakpoint
CREATE TABLE "app"."payslip_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"payslip_id" uuid NOT NULL,
	"component_id" uuid NOT NULL,
	"component_version_id" uuid NOT NULL,
	"inputs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payslip_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payslip_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payslip_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payslip_lines_payslip_fk" FOREIGN KEY ("tenant_id", "organization_id", "payslip_id") REFERENCES "app"."payslips"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payslip_lines_component_fk" FOREIGN KEY ("tenant_id", "organization_id", "component_id") REFERENCES "app"."payroll_components"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payslip_lines_component_version_fk" FOREIGN KEY ("tenant_id", "organization_id", "component_version_id") REFERENCES "app"."payroll_component_versions"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payslip_lines_tenant_org_payslip_component_unique" UNIQUE("tenant_id", "organization_id", "payslip_id", "component_id")
);
--> statement-breakpoint
SELECT audit.attach('app.payslip_lines', ARRAY['inputs', 'amount']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payslip_lines');
--> statement-breakpoint
CREATE TABLE "app"."payroll_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"employee_id" uuid,
	"code" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"severity" text NOT NULL,
	"resolved" boolean DEFAULT false NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_exceptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payroll_exceptions_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payroll_exceptions_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_exceptions_run_fk" FOREIGN KEY ("tenant_id", "organization_id", "run_id") REFERENCES "app"."payroll_runs"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_exceptions_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_exceptions_code_check" CHECK ("code" in ('NO_SALARY', 'NEGATIVE_NET', 'EXAMPLE_CONFIG', 'MISSING_INPUT', 'NO_BANK_ACCOUNT', 'FORMULA_ERROR')),
	CONSTRAINT "payroll_exceptions_severity_check" CHECK ("severity" in ('blocks', 'warns')),
	CONSTRAINT "payroll_exceptions_resolved_by_user_fk" FOREIGN KEY ("tenant_id", "resolved_by") REFERENCES "app"."users"("tenant_id", "id")
);
--> statement-breakpoint
CREATE INDEX "payroll_exceptions_tenant_org_run_idx" ON "app"."payroll_exceptions" USING btree ("tenant_id", "organization_id", "run_id");
--> statement-breakpoint
SELECT audit.attach('app.payroll_exceptions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payroll_exceptions');
--> statement-breakpoint
CREATE FUNCTION "app"."payroll_component_versions_guard"() RETURNS trigger
	LANGUAGE plpgsql
	SET search_path = pg_catalog, app, pg_temp
	AS $$
DECLARE
	v_last_end date;
BEGIN
	SELECT max(fp.end_date) INTO v_last_end
	FROM app.payslip_lines pl
	JOIN app.payslips p ON p.tenant_id = pl.tenant_id AND p.organization_id = pl.organization_id AND p.id = pl.payslip_id
	JOIN app.payroll_runs r ON r.tenant_id = p.tenant_id AND r.organization_id = p.organization_id AND r.id = p.run_id
	JOIN app.fiscal_periods fp ON fp.tenant_id = r.tenant_id AND fp.organization_id = r.organization_id AND fp.id = r.fiscal_period_id
	WHERE pl.tenant_id = OLD.tenant_id AND pl.organization_id = OLD.organization_id AND pl.component_version_id = OLD.id AND r.status in ('locked', 'superseded');
	IF v_last_end IS NULL THEN
		RETURN COALESCE(NEW, OLD);
	END IF;
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'payroll component version % is used by a locked payroll run', OLD.id
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_component_versions_frozen';
	END IF;
	IF NEW.component_id IS DISTINCT FROM OLD.component_id
		OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
		OR NEW.formula IS DISTINCT FROM OLD.formula
		OR NEW.params IS DISTINCT FROM OLD.params THEN
		RAISE EXCEPTION 'payroll component version % is used by a locked payroll run', OLD.id
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_component_versions_frozen';
	END IF;
	IF NEW.effective_to IS DISTINCT FROM OLD.effective_to AND NEW.effective_to IS NOT NULL AND NEW.effective_to <= v_last_end THEN
		RAISE EXCEPTION 'payroll component version % must stay in force through %', OLD.id, v_last_end
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_component_versions_frozen';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "payroll_component_versions_guard" BEFORE UPDATE OR DELETE ON "app"."payroll_component_versions" FOR EACH ROW EXECUTE FUNCTION "app"."payroll_component_versions_guard"()
