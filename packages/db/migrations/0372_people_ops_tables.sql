-- 0372_people_ops_tables (P7 unit H02): two bookkeeping tables in schema ops. Not audited (the audit check covers
-- schema app). attendance_recalc_queue: the (employee, day) pairs the attendance calculation must redo; written
-- only through enqueueAttendanceRecalc, read and deleted only by the job people.attendance.calc (unit H20).
-- people_job_runs: one row per entity, job and Kathmandu day, so a daily People job runs once a day.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "ops"."attendance_recalc_queue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"reason" text NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_recalc_queue_tenant_org_employee_date_unique" UNIQUE("tenant_id", "organization_id", "employee_id", "work_date"),
	CONSTRAINT "attendance_recalc_queue_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_recalc_queue_reason_check" CHECK ("reason" in ('import', 'mapping', 'checkin', 'correction', 'leave', 'shift', 'calendar', 'manual', 'first_run'))
);
--> statement-breakpoint
CREATE INDEX "attendance_recalc_queue_queued_idx" ON "ops"."attendance_recalc_queue" USING btree ("queued_at");
--> statement-breakpoint
CREATE TABLE "ops"."people_job_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"job" text NOT NULL,
	"run_date" date NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "people_job_runs_tenant_org_job_date_unique" UNIQUE("tenant_id", "organization_id", "job", "run_date"),
	CONSTRAINT "people_job_runs_job_check" CHECK ("job" in ('people.daily', 'people.retention'))
);
--> statement-breakpoint
SELECT app.enable_tenant_rls('ops.attendance_recalc_queue');
--> statement-breakpoint
SELECT app.enable_tenant_rls('ops.people_job_runs');
