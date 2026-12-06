-- 0375_work_calendar (P7 unit H09): the work calendar of each entity: dated weekend rules, holidays entered per BS
-- year, and the publish state of each BS year. Seeds one default calendar per existing entity with Saturday as the
-- weekend, marked unconfirmed (a company default, not a legal statement). Names are mirrored in
-- src/schema/work-calendar.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."work_calendars" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_calendars_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "work_calendars_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "work_calendars_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "work_calendars_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "work_calendars_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "work_calendars_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
	CONSTRAINT "work_calendars_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "work_calendars_one_default_per_entity" ON "app"."work_calendars" USING btree ("tenant_id", "organization_id") WHERE "is_default";
--> statement-breakpoint
CREATE TABLE "app"."work_calendar_weekend_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"calendar_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"weekend_days" smallint[] NOT NULL,
	"half_days" smallint[] DEFAULT '{}' NOT NULL,
	"confirmed_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_calendar_weekend_rules_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "work_calendar_weekend_rules_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "work_calendar_weekend_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "work_calendar_weekend_rules_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "work_calendar_weekend_rules_calendar_fk" FOREIGN KEY ("tenant_id", "organization_id", "calendar_id") REFERENCES "app"."work_calendars"("tenant_id", "organization_id", "id"),
	CONSTRAINT "work_calendar_weekend_rules_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "work_calendar_weekend_rules_dates_check" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
	CONSTRAINT "work_calendar_weekend_rules_days_check" CHECK ("weekend_days" <@ ARRAY[1,2,3,4,5,6,7]::smallint[] AND "half_days" <@ ARRAY[1,2,3,4,5,6,7]::smallint[] AND NOT ("weekend_days" && "half_days")),
	CONSTRAINT "work_calendar_weekend_rules_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "app"."work_calendar_weekend_rules" ADD CONSTRAINT "work_calendar_weekend_rules_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, "calendar_id" WITH =, daterange("effective_from", "effective_to", '[]') WITH &&);
--> statement-breakpoint
CREATE TABLE "app"."holidays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"calendar_id" uuid NOT NULL,
	"holiday_date" date NOT NULL,
	"name" text NOT NULL,
	"name_np" text,
	"kind" text DEFAULT 'public' NOT NULL,
	"audience" text DEFAULT 'all' NOT NULL,
	"half_day" boolean DEFAULT false NOT NULL,
	"bs_year" smallint NOT NULL,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "holidays_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "holidays_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "holidays_tenant_org_calendar_date_audience_unique" UNIQUE("tenant_id", "organization_id", "calendar_id", "holiday_date", "audience"),
	CONSTRAINT "holidays_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "holidays_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "holidays_calendar_fk" FOREIGN KEY ("tenant_id", "organization_id", "calendar_id") REFERENCES "app"."work_calendars"("tenant_id", "organization_id", "id"),
	CONSTRAINT "holidays_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "holidays_kind_check" CHECK ("kind" in ('public', 'company')),
	CONSTRAINT "holidays_audience_check" CHECK ("audience" in ('all', 'female', 'male')),
	CONSTRAINT "holidays_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 160),
	CONSTRAINT "holidays_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "holidays_tenant_org_calendar_bs_year_idx" ON "app"."holidays" USING btree ("tenant_id", "organization_id", "calendar_id", "bs_year");
--> statement-breakpoint
CREATE TABLE "app"."holiday_years" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"calendar_id" uuid NOT NULL,
	"bs_year" smallint NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "holiday_years_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "holiday_years_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "holiday_years_tenant_org_calendar_bs_year_unique" UNIQUE("tenant_id", "organization_id", "calendar_id", "bs_year"),
	CONSTRAINT "holiday_years_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "holiday_years_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "holiday_years_calendar_fk" FOREIGN KEY ("tenant_id", "organization_id", "calendar_id") REFERENCES "app"."work_calendars"("tenant_id", "organization_id", "id"),
	CONSTRAINT "holiday_years_published_by_user_fk" FOREIGN KEY ("tenant_id", "published_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "holiday_years_status_check" CHECK ("status" in ('draft', 'published')),
	CONSTRAINT "holiday_years_published_check" CHECK (("status" = 'published') = ("published_at" IS NOT NULL) AND ("published_at" IS NULL) = ("published_by" IS NULL)),
	CONSTRAINT "holiday_years_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
SELECT audit.attach('app.work_calendars');
--> statement-breakpoint
SELECT audit.attach('app.work_calendar_weekend_rules');
--> statement-breakpoint
SELECT audit.attach('app.holidays');
--> statement-breakpoint
SELECT audit.attach('app.holiday_years');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.work_calendars');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.work_calendar_weekend_rules');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.holidays');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.holiday_years');
--> statement-breakpoint
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0375', true),
	set_config('bos.correlation_id', 'migration-0375:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
DO $$
DECLARE
  target record;
  calendar uuid;
BEGIN
  FOR target IN SELECT org.tenant_id, org.id AS organization_id FROM app.organizations org ORDER BY org.tenant_id, org.id LOOP
    PERFORM set_config('bos.tenant_id', target.tenant_id::text, true);
    PERFORM set_config('bos.organization_id', target.organization_id::text, true);
    IF NOT EXISTS (
      SELECT 1 FROM app.work_calendars wc
      WHERE wc.tenant_id = target.tenant_id AND wc.organization_id = target.organization_id AND wc.is_default
    ) THEN
      INSERT INTO app.work_calendars (tenant_id, organization_id, name, is_default)
      VALUES (target.tenant_id, target.organization_id, 'Company calendar', true)
      RETURNING id INTO calendar;
      INSERT INTO app.work_calendar_weekend_rules (tenant_id, organization_id, calendar_id, effective_from, effective_to, weekend_days, half_days)
      VALUES (target.tenant_id, target.organization_id, calendar, DATE '2000-01-01', NULL, '{6}', '{}');
    END IF;
  END LOOP;
  PERFORM set_config('bos.tenant_id', '', true);
  PERFORM set_config('bos.organization_id', '', true);
END;
$$;
