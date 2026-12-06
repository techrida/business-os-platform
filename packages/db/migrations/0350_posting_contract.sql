-- 0350_posting_contract (P7 unit F01): the posting event contract. posting_events loses its two fixed lists (event
-- types are checked in code against the registry in @bos/contracts) and gains schema_version, accounting_date and
-- reverses_event_id. New tables: fiscal_years and fiscal_periods (the Nepali fiscal year and its twelve months),
-- gl_books (one row per entity: books state and late-date policy) and adviser_signoffs (who signed what). One
-- gl_books row in state 'setup' is written for every existing entity. Refers to nothing of 0340, 0345, 0355, 0360.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."posting_events" DROP CONSTRAINT "posting_events_source_type_check";
--> statement-breakpoint
ALTER TABLE "app"."posting_events" DROP CONSTRAINT "posting_events_event_check";
--> statement-breakpoint
ALTER TABLE "app"."posting_events" ADD COLUMN "schema_version" smallint DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."posting_events" ADD COLUMN "accounting_date" date;
--> statement-breakpoint
ALTER TABLE "app"."posting_events" ADD COLUMN "reverses_event_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."posting_events" ADD CONSTRAINT "posting_events_schema_version_check" CHECK ("schema_version" in (1, 2));
--> statement-breakpoint
ALTER TABLE "app"."posting_events" ADD CONSTRAINT "posting_events_accounting_date_check" CHECK ("schema_version" = 1 OR "accounting_date" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "app"."posting_events" ADD CONSTRAINT "posting_events_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."posting_events" ADD CONSTRAINT "posting_events_tenant_reverses_unique" UNIQUE("tenant_id", "reverses_event_id");
--> statement-breakpoint
ALTER TABLE "app"."posting_events" ADD CONSTRAINT "posting_events_reverses_fk" FOREIGN KEY ("tenant_id", "organization_id", "reverses_event_id") REFERENCES "app"."posting_events"("tenant_id", "organization_id", "id");
--> statement-breakpoint
CREATE INDEX "posting_events_tenant_org_created_idx" ON "app"."posting_events" USING btree ("tenant_id","organization_id","created_at");
--> statement-breakpoint
CREATE TABLE "app"."fiscal_years" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"label" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_years_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "fiscal_years_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "fiscal_years_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "fiscal_years_status_check" CHECK ("status" in ('open', 'closed')),
	CONSTRAINT "fiscal_years_closed_by_user_fk" FOREIGN KEY ("tenant_id", "closed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "fiscal_years_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "fiscal_years_version_check" CHECK ("version" >= 1),
	CONSTRAINT "fiscal_years_tenant_org_label_unique" UNIQUE("tenant_id", "organization_id", "label"),
	CONSTRAINT "fiscal_years_label_check" CHECK ("label" ~ '^[0-9]{4}/[0-9]{2}$'),
	CONSTRAINT "fiscal_years_dates_check" CHECK ("end_date" > "start_date"),
	CONSTRAINT "fiscal_years_closed_check" CHECK (("status" = 'closed') = ("closed_at" IS NOT NULL AND "closed_by" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "app"."fiscal_years" ADD CONSTRAINT "fiscal_years_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&);
--> statement-breakpoint
SELECT audit.attach('app.fiscal_years');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.fiscal_years');
--> statement-breakpoint
CREATE TABLE "app"."fiscal_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"fiscal_year_id" uuid NOT NULL,
	"period_no" smallint NOT NULL,
	"bs_year" smallint NOT NULL,
	"bs_month" smallint NOT NULL,
	"name" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"soft_closed_at" timestamp with time zone,
	"soft_closed_by" uuid,
	"hard_closed_at" timestamp with time zone,
	"hard_closed_by" uuid,
	"reopen_request_id" uuid,
	"last_reopen_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_periods_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "fiscal_periods_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "fiscal_periods_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "fiscal_periods_fiscal_year_fk" FOREIGN KEY ("tenant_id", "organization_id", "fiscal_year_id") REFERENCES "app"."fiscal_years"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fiscal_periods_status_check" CHECK ("status" in ('open', 'soft_closed', 'hard_closed')),
	CONSTRAINT "fiscal_periods_soft_closed_by_user_fk" FOREIGN KEY ("tenant_id", "soft_closed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "fiscal_periods_hard_closed_by_user_fk" FOREIGN KEY ("tenant_id", "hard_closed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "fiscal_periods_reopen_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "reopen_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fiscal_periods_version_check" CHECK ("version" >= 1),
	CONSTRAINT "fiscal_periods_tenant_org_year_period_no_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year_id", "period_no"),
	CONSTRAINT "fiscal_periods_period_no_check" CHECK ("period_no" BETWEEN 1 AND 12),
	CONSTRAINT "fiscal_periods_bs_month_check" CHECK ("bs_month" BETWEEN 1 AND 12),
	CONSTRAINT "fiscal_periods_dates_check" CHECK ("end_date" >= "start_date"),
	CONSTRAINT "fiscal_periods_soft_closed_check" CHECK (("status" = 'open') = ("soft_closed_at" IS NULL) AND ("soft_closed_at" IS NULL) = ("soft_closed_by" IS NULL)),
	CONSTRAINT "fiscal_periods_hard_closed_check" CHECK (("status" = 'hard_closed') = ("hard_closed_at" IS NOT NULL) AND ("hard_closed_at" IS NULL) = ("hard_closed_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "app"."fiscal_periods" ADD CONSTRAINT "fiscal_periods_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&);
--> statement-breakpoint
CREATE INDEX "fiscal_periods_tenant_org_start_idx" ON "app"."fiscal_periods" USING btree ("tenant_id","organization_id","start_date");
--> statement-breakpoint
SELECT audit.attach('app.fiscal_periods');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.fiscal_periods');
--> statement-breakpoint
CREATE TABLE "app"."gl_books" (
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"state" text DEFAULT 'setup' NOT NULL,
	"current_generation" integer DEFAULT 0 NOT NULL,
	"books_start_date" date,
	"trial_started_at" timestamp with time zone,
	"trial_started_by" uuid,
	"opened_at" timestamp with time zone,
	"opened_by" uuid,
	"late_date_policy" text DEFAULT 'first_open_period' NOT NULL,
	"rounding_tolerance_npr" numeric(18, 2) DEFAULT '0.05' NOT NULL,
	"stock_valuation_start_date" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gl_books_pkey" PRIMARY KEY("tenant_id", "organization_id"),
	CONSTRAINT "gl_books_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "gl_books_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "gl_books_state_check" CHECK ("state" in ('setup', 'trial', 'live')),
	CONSTRAINT "gl_books_trial_started_by_user_fk" FOREIGN KEY ("tenant_id", "trial_started_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "gl_books_opened_by_user_fk" FOREIGN KEY ("tenant_id", "opened_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "gl_books_late_date_policy_check" CHECK ("late_date_policy" in ('refuse', 'first_open_period')),
	CONSTRAINT "gl_books_version_check" CHECK ("version" >= 1),
	CONSTRAINT "gl_books_live_check" CHECK ("state" <> 'live' OR ("opened_at" IS NOT NULL AND "opened_by" IS NOT NULL)),
	CONSTRAINT "gl_books_generation_check" CHECK ("current_generation" >= 0),
	CONSTRAINT "gl_books_rounding_tolerance_check" CHECK ("rounding_tolerance_npr" >= 0)
);
--> statement-breakpoint
SELECT audit.attach('app.gl_books');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.gl_books');
--> statement-breakpoint
-- A books row is never deleted and stays with its entity, its state only moves forward (setup, trial, live), its generation never goes
-- down, the stock valuation start date is fixed once set, and the books start date is fixed once the books are live.
CREATE FUNCTION "app"."gl_books_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'gl_books: a books row is never deleted' USING ERRCODE = 'check_violation', CONSTRAINT = 'gl_books_no_delete';
	END IF;
	IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
		RAISE EXCEPTION 'gl_books: a books row stays with its entity' USING ERRCODE = 'check_violation', CONSTRAINT = 'gl_books_entity_fixed';
	END IF;
	IF (CASE NEW.state WHEN 'setup' THEN 0 WHEN 'trial' THEN 1 WHEN 'live' THEN 2 END)
		< (CASE OLD.state WHEN 'setup' THEN 0 WHEN 'trial' THEN 1 WHEN 'live' THEN 2 END) THEN
		RAISE EXCEPTION 'gl_books: the books state only moves forward (setup, trial, live)' USING ERRCODE = 'check_violation', CONSTRAINT = 'gl_books_state_backwards';
	END IF;
	IF NEW.current_generation < OLD.current_generation THEN
		RAISE EXCEPTION 'gl_books: current_generation never decreases' USING ERRCODE = 'check_violation', CONSTRAINT = 'gl_books_generation_backwards';
	END IF;
	IF OLD.stock_valuation_start_date IS NOT NULL AND NEW.stock_valuation_start_date IS DISTINCT FROM OLD.stock_valuation_start_date THEN
		RAISE EXCEPTION 'gl_books: stock_valuation_start_date is fixed once set' USING ERRCODE = 'check_violation', CONSTRAINT = 'gl_books_stock_valuation_start_fixed';
	END IF;
	IF OLD.state = 'live' AND OLD.books_start_date IS NOT NULL AND NEW.books_start_date IS DISTINCT FROM OLD.books_start_date THEN
		RAISE EXCEPTION 'gl_books: books_start_date is fixed once the books are live' USING ERRCODE = 'check_violation', CONSTRAINT = 'gl_books_books_start_fixed';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."gl_books_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "gl_books_guard" BEFORE UPDATE OR DELETE ON "app"."gl_books"
FOR EACH ROW EXECUTE FUNCTION "app"."gl_books_guard"();
--> statement-breakpoint
CREATE TABLE "app"."adviser_signoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"area" text NOT NULL,
	"adviser_name" text NOT NULL,
	"firm" text,
	"signed_on" date NOT NULL,
	"document_id" uuid NOT NULL,
	"covers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text,
	"recorded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "adviser_signoffs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "adviser_signoffs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "adviser_signoffs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "adviser_signoffs_area_check" CHECK ("area" in ('chart', 'posting_rules', 'vat', 'tds', 'fx', 'depreciation', 'payroll', 'statements', 'opening_balances')),
	CONSTRAINT "adviser_signoffs_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "adviser_signoffs_recorded_by_user_fk" FOREIGN KEY ("tenant_id", "recorded_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "adviser_signoffs_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "adviser_signoffs_adviser_name_check" CHECK (btrim("adviser_name") <> ''),
	CONSTRAINT "adviser_signoffs_covers_check" CHECK (jsonb_typeof("covers") = 'array' OR jsonb_typeof("covers") = 'object')
);
--> statement-breakpoint
CREATE INDEX "adviser_signoffs_tenant_org_area_idx" ON "app"."adviser_signoffs" USING btree ("tenant_id","organization_id","area","signed_on");
--> statement-breakpoint
SELECT audit.attach('app.adviser_signoffs');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.adviser_signoffs');
--> statement-breakpoint
CREATE TRIGGER "adviser_signoffs_append_only" BEFORE UPDATE OR DELETE ON "app"."adviser_signoffs"
FOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "app"."adviser_signoffs" FROM "bos_app";
--> statement-breakpoint
-- set_config(..., true) lasts to the end of the migrator's transaction, so the rows below are written to the audit
-- trail as system:migration-0350. Each row carries its own organization_id.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0350', true),
	set_config('bos.correlation_id', 'migration-0350:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
INSERT INTO "app"."gl_books" ("tenant_id", "organization_id")
SELECT "tenant_id", "id" FROM "app"."organizations" ORDER BY "tenant_id", "id"
ON CONFLICT ("tenant_id", "organization_id") DO NOTHING;
