SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."attendance_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"bs_year" smallint NOT NULL,
	"bs_month" smallint NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"lock_count" integer DEFAULT 0 NOT NULL,
	"locked_by" uuid,
	"locked_at" timestamp with time zone,
	"reopen_request_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_periods_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "attendance_periods_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_periods_tenant_org_bs_month_unique" UNIQUE("tenant_id", "organization_id", "bs_year", "bs_month"),
	CONSTRAINT "attendance_periods_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "attendance_periods_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "attendance_periods_locked_by_user_fk" FOREIGN KEY ("tenant_id", "locked_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "attendance_periods_reopen_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "reopen_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_periods_status_check" CHECK ("status" in ('open', 'locked')),
	CONSTRAINT "attendance_periods_bs_month_check" CHECK ("bs_month" BETWEEN 1 AND 12),
	CONSTRAINT "attendance_periods_dates_check" CHECK ("period_end" > "period_start"),
	CONSTRAINT "attendance_periods_locked_check" CHECK (("status" = 'locked') = ("locked_at" IS NOT NULL)),
	CONSTRAINT "attendance_periods_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "app"."attendance_periods" ADD CONSTRAINT "attendance_periods_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, daterange("period_start", "period_end", '[]') WITH &&);
--> statement-breakpoint
SELECT audit.attach('app.attendance_periods');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.attendance_periods');
--> statement-breakpoint
CREATE TABLE "app"."attendance_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"kind" text NOT NULL,
	"requested_in" timestamp with time zone,
	"requested_out" timestamp with time zone,
	"reason" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"approval_request_id" uuid,
	"locked_period" boolean DEFAULT false NOT NULL,
	"applied_at" timestamp with time zone,
	"filed_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_corrections_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "attendance_corrections_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_corrections_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "attendance_corrections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "attendance_corrections_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "attendance_corrections_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_corrections_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_corrections_filed_by_user_fk" FOREIGN KEY ("tenant_id", "filed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "attendance_corrections_kind_check" CHECK ("kind" in ('missed_punch', 'wrong_time', 'remote_work', 'on_duty')),
	CONSTRAINT "attendance_corrections_status_check" CHECK ("status" in ('draft', 'submitted', 'manager_approved', 'approved', 'returned', 'rejected', 'cancelled')),
	CONSTRAINT "attendance_corrections_times_check" CHECK (("kind" in ('remote_work', 'on_duty') OR "requested_in" IS NOT NULL OR "requested_out" IS NOT NULL) AND ("requested_in" IS NULL OR "requested_out" IS NULL OR "requested_out" > "requested_in")),
	CONSTRAINT "attendance_corrections_reason_check" CHECK (length(btrim("reason")) BETWEEN 1 AND 1000),
	CONSTRAINT "attendance_corrections_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "attendance_corrections_tenant_org_employee_date_idx" ON "app"."attendance_corrections" USING btree ("tenant_id", "organization_id", "employee_id", "work_date");
--> statement-breakpoint
CREATE INDEX "attendance_corrections_tenant_org_status_idx" ON "app"."attendance_corrections" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
SELECT audit.attach('app.attendance_corrections');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.attendance_corrections');
--> statement-breakpoint
ALTER TABLE "app"."attendance_days" ADD CONSTRAINT "attendance_days_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "period_id") REFERENCES "app"."attendance_periods"("tenant_id", "organization_id", "id");
--> statement-breakpoint
CREATE FUNCTION "app"."attendance_days_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_tenant uuid;
	v_org uuid;
	v_date date;
BEGIN
	IF TG_OP = 'DELETE' THEN
		v_tenant := OLD."tenant_id";
		v_org := OLD."organization_id";
		v_date := OLD."work_date";
	ELSE
		v_tenant := NEW."tenant_id";
		v_org := NEW."organization_id";
		v_date := NEW."work_date";
	END IF;
	IF EXISTS (SELECT 1 FROM "app"."attendance_periods" p WHERE p."tenant_id" = v_tenant AND p."organization_id" = v_org AND p."status" = 'locked' AND v_date BETWEEN p."period_start" AND p."period_end") THEN
		RAISE EXCEPTION 'attendance day % is in a locked attendance period', v_date
			USING ERRCODE = 'check_violation', CONSTRAINT = 'attendance_days_locked_check';
	END IF;
	IF TG_OP = 'UPDATE' AND OLD."work_date" IS DISTINCT FROM NEW."work_date" THEN
		IF EXISTS (SELECT 1 FROM "app"."attendance_periods" p WHERE p."tenant_id" = OLD."tenant_id" AND p."organization_id" = OLD."organization_id" AND p."status" = 'locked' AND OLD."work_date" BETWEEN p."period_start" AND p."period_end") THEN
			RAISE EXCEPTION 'attendance day % is in a locked attendance period', OLD."work_date"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'attendance_days_locked_check';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	ELSE
		RETURN NEW;
	END IF;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."attendance_days_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "attendance_days_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."attendance_days"
FOR EACH ROW EXECUTE FUNCTION "app"."attendance_days_guard"();
--> statement-breakpoint
