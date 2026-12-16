-- 0470_payroll_inputs: the payroll-input register of the People lane (P7 H23, US-514). Four tables: manual money
-- inputs, the register of one attendance period (versioned; locked registers are frozen by a guard), its lines and its
-- exceptions. Finance reads a locked register through PayrollInputsPort; no Finance table is referenced here.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."payroll_manual_inputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_npr" numeric(18, 2) NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"entered_by" uuid NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_manual_inputs_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "payroll_manual_inputs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_manual_inputs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payroll_manual_inputs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payroll_manual_inputs_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_manual_inputs_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "period_id") REFERENCES "app"."attendance_periods"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_manual_inputs_entered_by_user_fk" FOREIGN KEY ("tenant_id", "entered_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payroll_manual_inputs_approved_by_user_fk" FOREIGN KEY ("tenant_id", "approved_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payroll_manual_inputs_kind_check" CHECK ("kind" in ('deduction', 'addition')),
	CONSTRAINT "payroll_manual_inputs_status_check" CHECK ("status" in ('draft', 'approved', 'cancelled')),
	CONSTRAINT "payroll_manual_inputs_amount_check" CHECK ("amount_npr" > 0),
	CONSTRAINT "payroll_manual_inputs_approved_check" CHECK (("status" = 'approved') = ("approved_by" IS NOT NULL) AND ("approved_by" IS NULL) = ("approved_at" IS NULL)),
	CONSTRAINT "payroll_manual_inputs_sod_check" CHECK ("approved_by" IS NULL OR "approved_by" <> "entered_by"),
	CONSTRAINT "payroll_manual_inputs_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "payroll_manual_inputs_tenant_org_period_idx" ON "app"."payroll_manual_inputs" USING btree ("tenant_id", "organization_id", "period_id", "status");
--> statement-breakpoint
CREATE TABLE "app"."payroll_input_registers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"version_no" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"built_at" timestamp with time zone DEFAULT now() NOT NULL,
	"built_by" uuid NOT NULL,
	"locked_at" timestamp with time zone,
	"locked_by" uuid,
	"source_digest" text,
	"reopen_reason" text,
	"consumed_ref_id" uuid,
	"consumed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_input_registers_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "payroll_input_registers_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_input_registers_tenant_org_period_version_unique" UNIQUE("tenant_id", "organization_id", "period_id", "version_no"),
	CONSTRAINT "payroll_input_registers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payroll_input_registers_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payroll_input_registers_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "period_id") REFERENCES "app"."attendance_periods"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_input_registers_built_by_user_fk" FOREIGN KEY ("tenant_id", "built_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payroll_input_registers_locked_by_user_fk" FOREIGN KEY ("tenant_id", "locked_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payroll_input_registers_status_check" CHECK ("status" in ('draft', 'locked', 'superseded')),
	CONSTRAINT "payroll_input_registers_locked_check" CHECK (("status" = 'draft') = ("locked_at" IS NULL) AND ("locked_at" IS NULL) = ("source_digest" IS NULL)),
	CONSTRAINT "payroll_input_registers_consumed_check" CHECK (("consumed_ref_id" IS NULL) = ("consumed_at" IS NULL) AND ("consumed_ref_id" IS NULL OR "status" <> 'draft')),
	CONSTRAINT "payroll_input_registers_version_no_check" CHECK ("version_no" >= 1),
	CONSTRAINT "payroll_input_registers_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_input_registers_one_live_per_period" ON "app"."payroll_input_registers" USING btree ("tenant_id", "organization_id", "period_id") WHERE "status" in ('draft', 'locked');
--> statement-breakpoint
CREATE TABLE "app"."payroll_input_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"register_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"quantity" numeric(10, 2),
	"unit" text NOT NULL,
	"amount_npr" numeric(18, 2),
	"source_type" text NOT NULL,
	"source_id" uuid,
	"source_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_input_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "payroll_input_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_input_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payroll_input_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payroll_input_lines_register_fk" FOREIGN KEY ("tenant_id", "organization_id", "register_id") REFERENCES "app"."payroll_input_registers"("tenant_id", "organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "payroll_input_lines_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_input_lines_kind_check" CHECK ("kind" ~ '^[a-z][a-z0-9_]{0,59}$'),
	CONSTRAINT "payroll_input_lines_unit_check" CHECK ("unit" in ('days', 'minutes', 'npr')),
	CONSTRAINT "payroll_input_lines_value_check" CHECK (("unit" = 'npr') = ("amount_npr" IS NOT NULL) AND ("unit" = 'npr') = ("quantity" IS NULL)),
	CONSTRAINT "payroll_input_lines_source_type_check" CHECK ("source_type" in ('attendance_period', 'expense_payment_handoff', 'payroll_manual_input', 'attendance_correction'))
);
--> statement-breakpoint
CREATE INDEX "payroll_input_lines_tenant_org_register_employee_idx" ON "app"."payroll_input_lines" USING btree ("tenant_id", "organization_id", "register_id", "employee_id");
--> statement-breakpoint
CREATE INDEX "payroll_input_lines_tenant_org_source_idx" ON "app"."payroll_input_lines" USING btree ("tenant_id", "organization_id", "source_type", "source_id");
--> statement-breakpoint
CREATE TABLE "app"."payroll_input_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"register_id" uuid NOT NULL,
	"employee_id" uuid,
	"code" text NOT NULL,
	"severity" text NOT NULL,
	"detail" text NOT NULL,
	"waived_by" uuid,
	"waived_at" timestamp with time zone,
	"waive_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_input_exceptions_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "payroll_input_exceptions_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_input_exceptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payroll_input_exceptions_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payroll_input_exceptions_register_fk" FOREIGN KEY ("tenant_id", "organization_id", "register_id") REFERENCES "app"."payroll_input_registers"("tenant_id", "organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "payroll_input_exceptions_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_input_exceptions_waived_by_user_fk" FOREIGN KEY ("tenant_id", "waived_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payroll_input_exceptions_code_check" CHECK ("code" in ('attendance_incomplete', 'pending_leave', 'pending_correction', 'unmapped_punches', 'no_shift', 'no_join_date', 'calendar_unpublished', 'advance_overdue')),
	CONSTRAINT "payroll_input_exceptions_severity_check" CHECK ("severity" in ('blocker', 'warning')),
	CONSTRAINT "payroll_input_exceptions_waived_check" CHECK (("waived_by" IS NULL) = ("waived_at" IS NULL) AND ("waived_by" IS NULL) = ("waive_reason" IS NULL)),
	CONSTRAINT "payroll_input_exceptions_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "payroll_input_exceptions_tenant_org_register_idx" ON "app"."payroll_input_exceptions" USING btree ("tenant_id", "organization_id", "register_id", "severity");
--> statement-breakpoint
CREATE FUNCTION "app"."payroll_input_registers_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_allowed CONSTANT text[] := ARRAY['consumed_ref_id', 'consumed_at', 'status', 'reopen_reason', 'version', 'updated_at'];
BEGIN
	IF TG_OP = 'DELETE' THEN
		IF OLD."status" <> 'draft' THEN
			RAISE EXCEPTION 'payroll register % is % and cannot be deleted', OLD."id", OLD."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_input_registers_frozen_check';
		END IF;
		RETURN OLD;
	END IF;
	IF OLD."status" = 'draft' THEN
		RETURN NEW;
	END IF;
	IF OLD."status" = 'superseded' THEN
		RAISE EXCEPTION 'payroll register % is superseded and frozen', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_input_registers_frozen_check';
	END IF;
	IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
		RAISE EXCEPTION 'payroll register % is locked', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_input_registers_frozen_check';
	END IF;
	IF OLD."consumed_ref_id" IS NOT NULL AND (NEW."consumed_ref_id", NEW."consumed_at") IS DISTINCT FROM (OLD."consumed_ref_id", OLD."consumed_at") THEN
		RAISE EXCEPTION 'payroll register % is already consumed', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_input_registers_frozen_check';
	END IF;
	IF NEW."status" IS DISTINCT FROM OLD."status" THEN
		IF NOT (NEW."status" = 'superseded' AND NEW."reopen_reason" IS NOT NULL AND btrim(NEW."reopen_reason") <> '') THEN
			RAISE EXCEPTION 'payroll register %: locked -> % is not allowed', OLD."id", NEW."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_input_registers_frozen_check';
		END IF;
	END IF;
	IF NEW."status" = 'locked' AND NEW."reopen_reason" IS DISTINCT FROM OLD."reopen_reason" THEN
		RAISE EXCEPTION 'payroll register % may not change its reopen reason while locked', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_input_registers_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."payroll_input_registers_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "payroll_input_registers_guard" BEFORE UPDATE OR DELETE ON "app"."payroll_input_registers"
FOR EACH ROW EXECUTE FUNCTION "app"."payroll_input_registers_guard"();
--> statement-breakpoint
CREATE FUNCTION "app"."payroll_input_lines_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_status text;
	v_register uuid;
BEGIN
	v_register := CASE WHEN TG_OP = 'DELETE' THEN OLD."register_id" ELSE NEW."register_id" END;
	IF TG_OP = 'UPDATE' AND OLD."register_id" <> NEW."register_id" THEN
		RAISE EXCEPTION 'a payroll input line cannot move to another register'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_input_lines_locked_check';
	END IF;
	SELECT r."status" INTO v_status FROM "app"."payroll_input_registers" r
	 WHERE r."tenant_id" = (CASE WHEN TG_OP = 'DELETE' THEN OLD."tenant_id" ELSE NEW."tenant_id" END)
	   AND r."organization_id" = (CASE WHEN TG_OP = 'DELETE' THEN OLD."organization_id" ELSE NEW."organization_id" END)
	   AND r."id" = v_register FOR SHARE;
	IF v_status IS NULL THEN
		IF TG_OP = 'DELETE' THEN
			RETURN OLD;
		END IF;
		RETURN NEW;
	END IF;
	IF v_status <> 'draft' THEN
		RAISE EXCEPTION 'payroll register % is %; its lines cannot change', v_register, v_status
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_input_lines_locked_check';
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."payroll_input_lines_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "payroll_input_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."payroll_input_lines"
FOR EACH ROW EXECUTE FUNCTION "app"."payroll_input_lines_guard"();
--> statement-breakpoint
CREATE FUNCTION "app"."payroll_input_exceptions_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_status text;
	v_register uuid;
BEGIN
	v_register := CASE WHEN TG_OP = 'DELETE' THEN OLD."register_id" ELSE NEW."register_id" END;
	IF TG_OP = 'UPDATE' AND OLD."register_id" <> NEW."register_id" THEN
		RAISE EXCEPTION 'a payroll input exception cannot move to another register'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_input_exceptions_locked_check';
	END IF;
	SELECT r."status" INTO v_status FROM "app"."payroll_input_registers" r
	 WHERE r."tenant_id" = (CASE WHEN TG_OP = 'DELETE' THEN OLD."tenant_id" ELSE NEW."tenant_id" END)
	   AND r."organization_id" = (CASE WHEN TG_OP = 'DELETE' THEN OLD."organization_id" ELSE NEW."organization_id" END)
	   AND r."id" = v_register FOR SHARE;
	IF v_status IS NULL THEN
		IF TG_OP = 'DELETE' THEN
			RETURN OLD;
		END IF;
		RETURN NEW;
	END IF;
	IF v_status <> 'draft' THEN
		RAISE EXCEPTION 'payroll register % is %; its exceptions cannot change', v_register, v_status
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payroll_input_exceptions_locked_check';
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."payroll_input_exceptions_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "payroll_input_exceptions_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."payroll_input_exceptions"
FOR EACH ROW EXECUTE FUNCTION "app"."payroll_input_exceptions_guard"();
--> statement-breakpoint
SELECT audit.attach('app.payroll_manual_inputs');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payroll_manual_inputs');
--> statement-breakpoint
SELECT audit.attach('app.payroll_input_registers');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payroll_input_registers');
--> statement-breakpoint
SELECT audit.attach('app.payroll_input_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payroll_input_lines');
--> statement-breakpoint
SELECT audit.attach('app.payroll_input_exceptions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payroll_input_exceptions');
