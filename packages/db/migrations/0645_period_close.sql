-- 0645_period_close (P7 unit F25): the close checklist of a period (one row per period and one item row per check),
-- the balances stored at each hard close (append-only, a new revision after a reopen), one row per close of a fiscal
-- year (a year can be closed, reopened and closed again; each close is the source of one finance.year.closed event),
-- and fiscal_years.closing_journal_id. Nothing existing is changed except that one column; no row is written.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."period_close_checklists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"fiscal_period_id" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_checklists_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "period_close_checklists_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "period_close_checklists_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "period_close_checklists_fiscal_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "fiscal_period_id") REFERENCES "app"."fiscal_periods"("tenant_id", "organization_id", "id"),
	CONSTRAINT "period_close_checklists_status_check" CHECK ("status" in ('open', 'complete')),
	CONSTRAINT "period_close_checklists_version_check" CHECK ("version" >= 1),
	CONSTRAINT "period_close_checklists_tenant_org_period_unique" UNIQUE("tenant_id", "organization_id", "fiscal_period_id")
);
--> statement-breakpoint
SELECT audit.attach('app.period_close_checklists');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.period_close_checklists');
--> statement-breakpoint
CREATE TABLE "app"."period_close_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"checklist_id" uuid NOT NULL,
	"key" text NOT NULL,
	"check_result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"blocker_count" integer DEFAULT 0 NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"signed_by" uuid,
	"signed_at" timestamp with time zone,
	"note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "period_close_items_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "period_close_items_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "period_close_items_checklist_fk" FOREIGN KEY ("tenant_id", "organization_id", "checklist_id") REFERENCES "app"."period_close_checklists"("tenant_id", "organization_id", "id"),
	CONSTRAINT "period_close_items_key_check" CHECK ("key" in ('unposted_events', 'posting_exceptions', 'pending_manual_journals', 'bank_reconciliations', 'ar_tie_out', 'ap_tie_out', 'vat_return_prepared', 'payroll_run_locked', 'depreciation_posted', 'revaluation_posted', 'inventory')),
	CONSTRAINT "period_close_items_state_check" CHECK ("state" in ('open', 'done', 'waived')),
	CONSTRAINT "period_close_items_signed_by_user_fk" FOREIGN KEY ("tenant_id", "signed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "period_close_items_version_check" CHECK ("version" >= 1),
	CONSTRAINT "period_close_items_tenant_org_checklist_key_unique" UNIQUE("tenant_id", "organization_id", "checklist_id", "key"),
	CONSTRAINT "period_close_items_signed_check" CHECK (("state" = 'open') = ("signed_at" IS NULL) AND ("signed_at" IS NULL) = ("signed_by" IS NULL)),
	CONSTRAINT "period_close_items_waived_check" CHECK ("state" <> 'waived' OR ("note" IS NOT NULL AND btrim("note") <> ''))
);
--> statement-breakpoint
SELECT audit.attach('app.period_close_items');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.period_close_items');
--> statement-breakpoint
CREATE TABLE "app"."period_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"fiscal_period_id" uuid NOT NULL,
	"gl_account_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"opening_npr" numeric(18, 2) NOT NULL,
	"debit_npr" numeric(18, 2) NOT NULL,
	"credit_npr" numeric(18, 2) NOT NULL,
	"closing_npr" numeric(18, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_balances_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "period_balances_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "period_balances_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "period_balances_fiscal_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "fiscal_period_id") REFERENCES "app"."fiscal_periods"("tenant_id", "organization_id", "id"),
	CONSTRAINT "period_balances_gl_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "gl_account_id") REFERENCES "app"."gl_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "period_balances_tenant_org_period_account_revision_unique" UNIQUE("tenant_id", "organization_id", "fiscal_period_id", "gl_account_id", "revision"),
	CONSTRAINT "period_balances_revision_check" CHECK ("revision" >= 1),
	CONSTRAINT "period_balances_sum_check" CHECK ("closing_npr" = "opening_npr" + "debit_npr" - "credit_npr")
);
--> statement-breakpoint
CREATE TRIGGER "period_balances_append_only" BEFORE UPDATE OR DELETE ON "app"."period_balances" FOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "app"."period_balances" FROM "bos_app";
--> statement-breakpoint
SELECT audit.attach('app.period_balances');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.period_balances');
--> statement-breakpoint
CREATE TABLE "app"."fiscal_year_closes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"fiscal_year_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"closed_by" uuid NOT NULL,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reopened_at" timestamp with time zone,
	"reopen_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_year_closes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "fiscal_year_closes_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "fiscal_year_closes_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "fiscal_year_closes_fiscal_year_fk" FOREIGN KEY ("tenant_id", "organization_id", "fiscal_year_id") REFERENCES "app"."fiscal_years"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fiscal_year_closes_closed_by_user_fk" FOREIGN KEY ("tenant_id", "closed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "fiscal_year_closes_reopen_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "reopen_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fiscal_year_closes_tenant_org_year_revision_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year_id", "revision"),
	CONSTRAINT "fiscal_year_closes_revision_check" CHECK ("revision" >= 1)
);
--> statement-breakpoint
SELECT audit.attach('app.fiscal_year_closes');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.fiscal_year_closes');
--> statement-breakpoint
ALTER TABLE "app"."fiscal_years" ADD COLUMN "closing_journal_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."fiscal_years" ADD CONSTRAINT "fiscal_years_closing_journal_fk" FOREIGN KEY ("tenant_id", "organization_id", "closing_journal_id") REFERENCES "app"."journals"("tenant_id", "organization_id", "id")
