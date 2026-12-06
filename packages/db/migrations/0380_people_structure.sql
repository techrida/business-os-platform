-- 0380_people_structure (P7 unit H03): job positions, dated position rows and dated manager rows of an employee.
-- A row is in force on a day when effective_from <= day <= coalesce(effective_to, infinity); both ends count, so the
-- no-overlap constraints use daterange '[]'. No job "applies" a row: readers ask for a day. A functional manager row
-- may not close a loop in the reporting line (guard trigger below). Names are mirrored in src/schema/people-structure.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"department_id" uuid NOT NULL,
	"grade" text,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "positions_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "positions_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "positions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "positions_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "positions_department_fk" FOREIGN KEY ("tenant_id", "organization_id", "department_id") REFERENCES "app"."departments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "positions_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "positions_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "positions_retired_at_check" CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "positions_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 120),
	CONSTRAINT "positions_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "positions_tenant_org_department_active_title_unique" ON "app"."positions" USING btree ("tenant_id", "organization_id", "department_id", lower(btrim("title"))) WHERE "status" = 'active';
--> statement-breakpoint
CREATE INDEX "positions_tenant_org_department_idx" ON "app"."positions" USING btree ("tenant_id", "organization_id", "department_id");
--> statement-breakpoint
CREATE TABLE "app"."employee_position_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"is_primary" boolean DEFAULT true NOT NULL,
	"note" text,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_position_assignments_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "employee_position_assignments_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_position_assignments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "employee_position_assignments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "employee_position_assignments_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_position_assignments_position_fk" FOREIGN KEY ("tenant_id", "organization_id", "position_id") REFERENCES "app"."positions"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_position_assignments_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "employee_position_assignments_dates_check" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
	CONSTRAINT "employee_position_assignments_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "app"."employee_position_assignments" ADD CONSTRAINT "employee_position_assignments_primary_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, "employee_id" WITH =, daterange("effective_from", "effective_to", '[]') WITH &&) WHERE ("is_primary");
--> statement-breakpoint
CREATE INDEX "employee_position_assignments_tenant_org_employee_from_idx" ON "app"."employee_position_assignments" USING btree ("tenant_id", "organization_id", "employee_id", "effective_from");
--> statement-breakpoint
CREATE INDEX "employee_position_assignments_tenant_org_position_idx" ON "app"."employee_position_assignments" USING btree ("tenant_id", "organization_id", "position_id");
--> statement-breakpoint
CREATE TABLE "app"."employee_manager_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"manager_employee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"project_id" uuid,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"end_reason" text,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_manager_assignments_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "employee_manager_assignments_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_manager_assignments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "employee_manager_assignments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "employee_manager_assignments_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_manager_assignments_manager_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "manager_employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_manager_assignments_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_manager_assignments_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "employee_manager_assignments_kind_check" CHECK ("kind" in ('functional', 'project')),
	CONSTRAINT "employee_manager_assignments_project_check" CHECK (("kind" = 'project') = ("project_id" IS NOT NULL)),
	CONSTRAINT "employee_manager_assignments_self_check" CHECK ("manager_employee_id" <> "employee_id"),
	CONSTRAINT "employee_manager_assignments_dates_check" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
	CONSTRAINT "employee_manager_assignments_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "app"."employee_manager_assignments" ADD CONSTRAINT "employee_manager_assignments_functional_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, "employee_id" WITH =, daterange("effective_from", "effective_to", '[]') WITH &&) WHERE ("kind" = 'functional');
--> statement-breakpoint
ALTER TABLE "app"."employee_manager_assignments" ADD CONSTRAINT "employee_manager_assignments_project_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, "employee_id" WITH =, "project_id" WITH =, daterange("effective_from", "effective_to", '[]') WITH &&) WHERE ("kind" = 'project');
--> statement-breakpoint
CREATE INDEX "employee_manager_assignments_tenant_org_employee_from_idx" ON "app"."employee_manager_assignments" USING btree ("tenant_id", "organization_id", "employee_id", "effective_from");
--> statement-breakpoint
CREATE FUNCTION "app"."employee_manager_assignments_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_day date;
	v_cur uuid;
	v_next uuid;
	v_depth integer;
BEGIN
	-- Project rows never form a reporting line. A row naming the employee as their own manager is left to
	-- employee_manager_assignments_self_check (CHECK constraints run after BEFORE triggers).
	IF NEW."kind" <> 'functional' OR NEW."manager_employee_id" = NEW."employee_id" THEN
		RETURN NEW;
	END IF;
	-- An update that keeps the link and does not make the row last longer cannot add a loop.
	IF TG_OP = 'UPDATE'
	   AND NEW."manager_employee_id" = OLD."manager_employee_id"
	   AND NEW."employee_id" = OLD."employee_id"
	   AND NEW."effective_from" = OLD."effective_from"
	   AND NEW."kind" = OLD."kind"
	   AND (OLD."effective_to" IS NULL OR (NEW."effective_to" IS NOT NULL AND NEW."effective_to" <= OLD."effective_to")) THEN
		RETURN NEW;
	END IF;
	-- Two functional writes of one entity wait for each other, so two opposite rows cannot both pass. Each SELECT
	-- below takes a new snapshot (READ COMMITTED) and sees what the other transaction committed.
	PERFORM pg_advisory_xact_lock(hashtextextended('employee_manager_assignments:' || NEW."tenant_id"::text || ':' || NEW."organization_id"::text, 0));
	-- Links only appear on a start day, so the start days inside the new row's range are the only days to check.
	FOR v_day IN
		SELECT NEW."effective_from"
		UNION
		SELECT r."effective_from"
		  FROM "app"."employee_manager_assignments" r
		 WHERE r."tenant_id" = NEW."tenant_id"
		   AND r."organization_id" = NEW."organization_id"
		   AND r."kind" = 'functional'
		   AND r."id" <> NEW."id"
		   AND r."effective_from" > NEW."effective_from"
		   AND (NEW."effective_to" IS NULL OR r."effective_from" <= NEW."effective_to")
		ORDER BY 1
	LOOP
		v_cur := NEW."manager_employee_id";
		v_depth := 0;
		LOOP
			IF v_cur = NEW."employee_id" THEN
				RAISE EXCEPTION 'employee % would report to themselves through the reporting line on %', NEW."employee_id", v_day
					USING ERRCODE = 'check_violation', CONSTRAINT = 'employee_manager_assignments_loop_check';
			END IF;
			v_depth := v_depth + 1;
			IF v_depth > 20 THEN
				RAISE EXCEPTION 'the reporting line above employee % is deeper than 20 on %', NEW."employee_id", v_day
					USING ERRCODE = 'check_violation', CONSTRAINT = 'employee_manager_assignments_loop_check';
			END IF;
			v_next := NULL;
			SELECT r."manager_employee_id" INTO v_next
			  FROM "app"."employee_manager_assignments" r
			 WHERE r."tenant_id" = NEW."tenant_id"
			   AND r."organization_id" = NEW."organization_id"
			   AND r."kind" = 'functional'
			   AND r."id" <> NEW."id"
			   AND r."employee_id" = v_cur
			   AND r."effective_from" <= v_day
			   AND (r."effective_to" IS NULL OR r."effective_to" >= v_day)
			 LIMIT 1;
			IF v_next IS NULL THEN
				EXIT;
			END IF;
			v_cur := v_next;
		END LOOP;
	END LOOP;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."employee_manager_assignments_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "employee_manager_assignments_guard" BEFORE INSERT OR UPDATE ON "app"."employee_manager_assignments"
FOR EACH ROW EXECUTE FUNCTION "app"."employee_manager_assignments_guard"();
--> statement-breakpoint
SELECT audit.attach('app.positions');
--> statement-breakpoint
SELECT audit.attach('app.employee_position_assignments');
--> statement-breakpoint
SELECT audit.attach('app.employee_manager_assignments');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.positions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.employee_position_assignments');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.employee_manager_assignments');
