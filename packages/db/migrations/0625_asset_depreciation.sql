-- 0625_asset_depreciation (P7 unit F24): depreciation runs per fiscal period with one line per asset, and asset
-- disposals. A run and a disposal are approved through the asset_depreciation_run and asset_disposal workflows and
-- then post finance.depreciation.posted or finance.asset.disposed.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."asset_depreciation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"fiscal_period_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"is_trial" boolean NOT NULL,
	"approval_request_id" uuid,
	"prepared_by" uuid NOT NULL,
	"posted_at" timestamp with time zone,
	"total_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_depreciation_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "asset_depreciation_runs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "asset_depreciation_runs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_depreciation_runs_fiscal_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "fiscal_period_id") REFERENCES "app"."fiscal_periods"("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_depreciation_runs_status_check" CHECK ("status" in ('draft', 'pending_approval', 'posted', 'reversed')),
	CONSTRAINT "asset_depreciation_runs_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_depreciation_runs_prepared_by_user_fk" FOREIGN KEY ("tenant_id", "prepared_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "asset_depreciation_runs_version_check" CHECK ("version" >= 1),
	CONSTRAINT "asset_depreciation_runs_posted_check" CHECK (("status" in ('posted', 'reversed')) = ("posted_at" IS NOT NULL)),
	CONSTRAINT "asset_depreciation_runs_total_check" CHECK ("total_npr" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "asset_depreciation_runs_tenant_org_period_live_unique" ON "app"."asset_depreciation_runs" USING btree ("tenant_id","organization_id","fiscal_period_id") WHERE "status" in ('pending_approval', 'posted');
--> statement-breakpoint
CREATE UNIQUE INDEX "asset_depreciation_runs_tenant_org_period_draft_unique" ON "app"."asset_depreciation_runs" USING btree ("tenant_id","organization_id","fiscal_period_id") WHERE "status" = 'draft';
--> statement-breakpoint
SELECT audit.attach('app.asset_depreciation_runs');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.asset_depreciation_runs');
--> statement-breakpoint
CREATE TABLE "app"."asset_depreciation_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"asset_class_id" uuid NOT NULL,
	"cost_center_id" uuid,
	"opening_nbv" numeric(18, 2) NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"closing_nbv" numeric(18, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_depreciation_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "asset_depreciation_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "asset_depreciation_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_depreciation_lines_run_fk" FOREIGN KEY ("tenant_id", "organization_id", "run_id") REFERENCES "app"."asset_depreciation_runs"("tenant_id", "organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "asset_depreciation_lines_asset_fk" FOREIGN KEY ("tenant_id", "organization_id", "asset_id") REFERENCES "app"."fixed_assets"("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_depreciation_lines_asset_class_fk" FOREIGN KEY ("tenant_id", "organization_id", "asset_class_id") REFERENCES "app"."asset_classes"("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_depreciation_lines_cost_center_fk" FOREIGN KEY ("tenant_id", "organization_id", "cost_center_id") REFERENCES "app"."cost_centers"("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_depreciation_lines_tenant_org_run_asset_unique" UNIQUE("tenant_id", "organization_id", "run_id", "asset_id"),
	CONSTRAINT "asset_depreciation_lines_amounts_check" CHECK ("amount" >= 0 AND "closing_nbv" = "opening_nbv" - "amount" AND "closing_nbv" >= 0)
);
--> statement-breakpoint
CREATE INDEX "asset_depreciation_lines_tenant_org_asset_idx" ON "app"."asset_depreciation_lines" USING btree ("tenant_id","organization_id","asset_id");
--> statement-breakpoint
SELECT audit.attach('app.asset_depreciation_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.asset_depreciation_lines');
--> statement-breakpoint
CREATE TABLE "app"."asset_disposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"disposed_on" date NOT NULL,
	"kind" text NOT NULL,
	"proceeds" numeric(18, 2) DEFAULT 0 NOT NULL,
	"proceeds_bank_account_id" uuid,
	"approval_request_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"requested_by" uuid NOT NULL,
	"nbv_npr" numeric(18, 2),
	"gain_loss_npr" numeric(18, 2),
	"posted_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_disposals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "asset_disposals_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "asset_disposals_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_disposals_asset_fk" FOREIGN KEY ("tenant_id", "organization_id", "asset_id") REFERENCES "app"."fixed_assets"("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_disposals_kind_check" CHECK ("kind" in ('sale', 'scrap', 'loss')),
	CONSTRAINT "asset_disposals_proceeds_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "proceeds_bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_disposals_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_disposals_status_check" CHECK ("status" in ('draft', 'pending_approval', 'posted', 'rejected')),
	CONSTRAINT "asset_disposals_requested_by_user_fk" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "asset_disposals_version_check" CHECK ("version" >= 1),
	CONSTRAINT "asset_disposals_proceeds_check" CHECK ("proceeds" >= 0 AND ("kind" = 'sale' OR "proceeds" = 0)),
	CONSTRAINT "asset_disposals_posted_check" CHECK (("status" = 'posted') = ("posted_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "asset_disposals_tenant_org_asset_live_unique" ON "app"."asset_disposals" USING btree ("tenant_id","organization_id","asset_id") WHERE "status" in ('pending_approval', 'posted');
--> statement-breakpoint
SELECT audit.attach('app.asset_disposals');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.asset_disposals');
