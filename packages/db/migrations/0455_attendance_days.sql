-- 0455_attendance_days (P7 unit H20): one derived attendance record per employee and Kathmandu day, recomputed by
-- the job people.attendance.calc from device punches, web check-ins, the shift, the work calendar and approved
-- leave. sources holds no coordinate and no photo id. period_id gets its foreign key and the lock guard from
-- unit H22 (migration 0465). A recalculation with the same result writes no audit event (ignored columns).
-- Names are mirrored in src/schema/attendance-days.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."attendance_days" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"day_kind" text NOT NULL,
	"shift_id" uuid,
	"first_in" timestamp with time zone,
	"last_out" timestamp with time zone,
	"worked_minutes" integer DEFAULT 0 NOT NULL,
	"late_minutes" integer DEFAULT 0 NOT NULL,
	"early_minutes" integer DEFAULT 0 NOT NULL,
	"overtime_minutes" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"leave_request_id" uuid,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"exception_codes" text[] DEFAULT '{}'::text[] NOT NULL,
	"calc_version" integer DEFAULT 1 NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"period_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_days_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "attendance_days_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_days_tenant_org_employee_date_unique" UNIQUE("tenant_id", "organization_id", "employee_id", "work_date"),
	CONSTRAINT "attendance_days_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "attendance_days_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "attendance_days_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_days_shift_fk" FOREIGN KEY ("tenant_id", "organization_id", "shift_id") REFERENCES "app"."shifts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_days_leave_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "leave_request_id") REFERENCES "app"."leave_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_days_day_kind_check" CHECK ("day_kind" in ('workday', 'weekend', 'holiday')),
	CONSTRAINT "attendance_days_status_check" CHECK ("status" in ('present', 'half_day', 'absent', 'on_leave', 'holiday', 'weekend', 'incomplete')),
	CONSTRAINT "attendance_days_minutes_check" CHECK ("worked_minutes" >= 0 AND "late_minutes" >= 0 AND "early_minutes" >= 0 AND "overtime_minutes" >= 0)
);
--> statement-breakpoint
CREATE INDEX "attendance_days_tenant_org_date_idx" ON "app"."attendance_days" USING btree ("tenant_id", "organization_id", "work_date");
--> statement-breakpoint
CREATE INDEX "attendance_days_tenant_org_period_idx" ON "app"."attendance_days" USING btree ("tenant_id", "organization_id", "period_id");
--> statement-breakpoint
SELECT audit.attach('app.attendance_days', '{}', ARRAY['computed_at', 'calc_version', 'updated_at']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.attendance_days');
