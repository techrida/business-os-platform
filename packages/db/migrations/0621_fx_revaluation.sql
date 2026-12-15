-- 0621_fx_revaluation (P7 unit F22): currency revaluation runs per fiscal period with one line per open foreign
-- receivable, payable or foreign bank balance. A run is approved through the fx_revaluation workflow; the approval
-- posts finance.fx_revaluation.posted on the period's last day and its reversal on the next period's first day.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."fx_revaluation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"fiscal_period_id" uuid NOT NULL,
	"as_of_date" date NOT NULL,
	"rates" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"approval_request_id" uuid,
	"prepared_by" uuid NOT NULL,
	"posted_at" timestamp with time zone,
	"reversed_at" timestamp with time zone,
	"total_gain_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"total_loss_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fx_revaluation_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "fx_revaluation_runs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "fx_revaluation_runs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "fx_revaluation_runs_fiscal_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "fiscal_period_id") REFERENCES "app"."fiscal_periods"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fx_revaluation_runs_status_check" CHECK ("status" in ('draft', 'pending_approval', 'posted', 'reversed')),
	CONSTRAINT "fx_revaluation_runs_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fx_revaluation_runs_prepared_by_user_fk" FOREIGN KEY ("tenant_id", "prepared_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "fx_revaluation_runs_version_check" CHECK ("version" >= 1),
	CONSTRAINT "fx_revaluation_runs_posted_check" CHECK (("status" in ('posted', 'reversed')) = ("posted_at" IS NOT NULL)),
	CONSTRAINT "fx_revaluation_runs_reversed_check" CHECK (("status" = 'reversed') = ("reversed_at" IS NOT NULL)),
	CONSTRAINT "fx_revaluation_runs_totals_check" CHECK ("total_gain_npr" >= 0 AND "total_loss_npr" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "fx_revaluation_runs_tenant_org_period_live_unique" ON "app"."fx_revaluation_runs" USING btree ("tenant_id","organization_id","fiscal_period_id") WHERE "status" in ('pending_approval', 'posted', 'reversed');
--> statement-breakpoint
CREATE UNIQUE INDEX "fx_revaluation_runs_tenant_org_period_draft_unique" ON "app"."fx_revaluation_runs" USING btree ("tenant_id","organization_id","fiscal_period_id") WHERE "status" = 'draft';
--> statement-breakpoint
SELECT audit.attach('app.fx_revaluation_runs');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.fx_revaluation_runs');
--> statement-breakpoint
CREATE TABLE "app"."fx_revaluation_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"open_item_id" uuid,
	"bank_account_id" uuid,
	"currency" char(3) NOT NULL,
	"open_amount" numeric(18, 2) NOT NULL,
	"carrying_npr" numeric(18, 2) NOT NULL,
	"revalued_npr" numeric(18, 2) NOT NULL,
	"difference_npr" numeric(18, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fx_revaluation_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "fx_revaluation_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "fx_revaluation_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "fx_revaluation_lines_run_fk" FOREIGN KEY ("tenant_id", "organization_id", "run_id") REFERENCES "app"."fx_revaluation_runs"("tenant_id", "organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "fx_revaluation_lines_open_item_fk" FOREIGN KEY ("tenant_id", "organization_id", "open_item_id") REFERENCES "app"."open_items"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fx_revaluation_lines_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fx_revaluation_lines_subject_check" CHECK (num_nonnulls("open_item_id", "bank_account_id") = 1),
	CONSTRAINT "fx_revaluation_lines_currency_check" CHECK ("currency" in ('INR', 'USD')),
	CONSTRAINT "fx_revaluation_lines_difference_check" CHECK ("difference_npr" = "revalued_npr" - "carrying_npr")
);
--> statement-breakpoint
CREATE INDEX "fx_revaluation_lines_tenant_org_run_idx" ON "app"."fx_revaluation_lines" USING btree ("tenant_id","organization_id","run_id");
--> statement-breakpoint
SELECT audit.attach('app.fx_revaluation_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.fx_revaluation_lines');
