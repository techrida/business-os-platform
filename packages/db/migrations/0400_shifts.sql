-- 0400_shifts (P7 unit H19): work shifts (Kathmandu wall times, break, grace, day lengths, overtime start) and
-- dated shift assignments per employee, or for the whole entity when employee_id is NULL. Two assignments of the
-- same employee (or two entity defaults) never overlap on a weekday: a guard trigger refuses it, because btree_gist
-- gives no GiST operator class for smallint[] overlap. No row ships. Names are mirrored in
-- src/schema/attendance-shifts.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"crosses_midnight" boolean DEFAULT false NOT NULL,
	"break_minutes" integer DEFAULT 0 NOT NULL,
	"grace_in_minutes" integer DEFAULT 0 NOT NULL,
	"grace_out_minutes" integer DEFAULT 0 NOT NULL,
	"full_day_minutes" integer NOT NULL,
	"half_day_minutes" integer NOT NULL,
	"overtime_after_minutes" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shifts_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "shifts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "shifts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "shifts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "shifts_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "shifts_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "shifts_times_check" CHECK ("crosses_midnight" = ("end_time" <= "start_time")),
	CONSTRAINT "shifts_minutes_check" CHECK ("break_minutes" >= 0 AND "grace_in_minutes" >= 0 AND "grace_out_minutes" >= 0 AND "half_day_minutes" > 0 AND "full_day_minutes" >= "half_day_minutes" AND "full_day_minutes" <= 1440 AND ("overtime_after_minutes" IS NULL OR "overtime_after_minutes" >= "full_day_minutes")),
	CONSTRAINT "shifts_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
	CONSTRAINT "shifts_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "shifts_tenant_org_active_name_unique" ON "app"."shifts" ("tenant_id", "organization_id", lower(btrim("name"))) WHERE "status" = 'active';
--> statement-breakpoint
CREATE TABLE "app"."shift_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid,
	"shift_id" uuid NOT NULL,
	"weekdays" smallint[] NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_assignments_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "shift_assignments_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "shift_assignments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "shift_assignments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "shift_assignments_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "shift_assignments_shift_fk" FOREIGN KEY ("tenant_id", "organization_id", "shift_id") REFERENCES "app"."shifts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "shift_assignments_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "shift_assignments_weekdays_check" CHECK (cardinality("weekdays") >= 1 AND "weekdays" <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
	CONSTRAINT "shift_assignments_dates_check" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
	CONSTRAINT "shift_assignments_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "shift_assignments_tenant_org_employee_from_idx" ON "app"."shift_assignments" USING btree ("tenant_id", "organization_id", "employee_id", "effective_from");
--> statement-breakpoint
-- One owner key per employee, or one 'default' key per entity (employee_id NULL): the guard serialises writers of
-- that key, then refuses a row that shares a weekday and a date with another row of the same key.
CREATE FUNCTION "app"."shift_assignments_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_other uuid;
BEGIN
	PERFORM pg_advisory_xact_lock(hashtext('shift_assignments:' || NEW."tenant_id"::text || ':' || NEW."organization_id"::text || ':' || COALESCE(NEW."employee_id"::text, 'default')));
	SELECT a."id" INTO v_other
	FROM "app"."shift_assignments" a
	WHERE a."tenant_id" = NEW."tenant_id"
		AND a."organization_id" = NEW."organization_id"
		AND a."employee_id" IS NOT DISTINCT FROM NEW."employee_id"
		AND a."id" <> NEW."id"
		AND a."weekdays" && NEW."weekdays"
		AND daterange(a."effective_from", a."effective_to", '[]') && daterange(NEW."effective_from", NEW."effective_to", '[]')
	LIMIT 1;
	IF FOUND THEN
		RAISE EXCEPTION 'shift assignment % overlaps assignment % on a weekday and a date', NEW."id", v_other
			USING ERRCODE = 'check_violation', CONSTRAINT = 'shift_assignments_no_overlap';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."shift_assignments_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "shift_assignments_guard" BEFORE INSERT OR UPDATE ON "app"."shift_assignments"
FOR EACH ROW EXECUTE FUNCTION "app"."shift_assignments_guard"();
--> statement-breakpoint
SELECT audit.attach('app.shifts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.shifts');
--> statement-breakpoint
SELECT audit.attach('app.shift_assignments');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.shift_assignments');
