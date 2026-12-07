-- 0385_retention_runs (P7 unit H05): one row per entity, Kathmandu day and data class of private People data, written by
-- the daily retention run. outcome 'not_set' is the "Retention not set" state: the class's period setting is empty, so
-- nothing was purged. Names are mirrored in src/schema/people-retention.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."retention_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"run_date" date NOT NULL,
	"data_class" text NOT NULL,
	"retention_months" integer,
	"cut_off" date,
	"outcome" text NOT NULL,
	"purged_count" integer DEFAULT 0 NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "retention_runs_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "retention_runs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "retention_runs_tenant_org_date_class_unique" UNIQUE("tenant_id", "organization_id", "run_date", "data_class"),
	CONSTRAINT "retention_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "retention_runs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "retention_runs_data_class_check" CHECK ("data_class" in ('checkin_photo', 'checkin_location', 'raw_punches', 'leave_evidence', 'employee_file', 'performance_reviews')),
	CONSTRAINT "retention_runs_outcome_check" CHECK ("outcome" in ('not_set', 'nothing_due', 'purged')),
	CONSTRAINT "retention_runs_not_set_check" CHECK (("outcome" = 'not_set') = ("retention_months" IS NULL) AND ("retention_months" IS NULL) = ("cut_off" IS NULL)),
	CONSTRAINT "retention_runs_count_check" CHECK ("purged_count" >= 0 AND ("outcome" = 'purged') = ("purged_count" > 0))
);
--> statement-breakpoint
CREATE INDEX "retention_runs_tenant_org_class_date_idx" ON "app"."retention_runs" USING btree ("tenant_id", "organization_id", "data_class", "run_date");
--> statement-breakpoint
SELECT audit.attach('app.retention_runs');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.retention_runs');
