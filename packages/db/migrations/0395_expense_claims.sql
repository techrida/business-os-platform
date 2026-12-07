-- 0395_expense_claims (P7 unit H14): expense categories (each tied to an expense account, with a receipt rule),
-- dated spending limits, expense claims with lines in NPR, INR or USD (each line converted to NPR with the dated
-- FX rate), and the receipt files of each line. advance_id is a plain column here; H16 adds its FK. No row ships.
-- Names are mirrored in src/schema/expenses.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."expense_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"expense_account_id" uuid NOT NULL,
	"receipt_required" boolean DEFAULT true NOT NULL,
	"receipt_exempt_below_npr" numeric(18, 2),
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_categories_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "expense_categories_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "expense_categories_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "expense_categories_expense_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "expense_account_id") REFERENCES "app"."expense_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_categories_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "expense_categories_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "expense_categories_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
	CONSTRAINT "expense_categories_receipt_exempt_check" CHECK ("receipt_exempt_below_npr" IS NULL OR "receipt_exempt_below_npr" > 0),
	CONSTRAINT "expense_categories_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "expense_categories_tenant_org_active_name_unique" ON "app"."expense_categories" ("tenant_id", "organization_id", lower(btrim("name"))) WHERE "status" = 'active';
--> statement-breakpoint
CREATE TABLE "app"."expense_policy_limits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"category_id" uuid,
	"role_key" text,
	"department_id" uuid,
	"project_id" uuid,
	"basis" text NOT NULL,
	"limit_npr" numeric(18, 2) NOT NULL,
	"on_breach" text NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_policy_limits_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "expense_policy_limits_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_policy_limits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "expense_policy_limits_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "expense_policy_limits_category_fk" FOREIGN KEY ("tenant_id", "organization_id", "category_id") REFERENCES "app"."expense_categories"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_policy_limits_department_fk" FOREIGN KEY ("tenant_id", "organization_id", "department_id") REFERENCES "app"."departments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_policy_limits_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_policy_limits_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "expense_policy_limits_basis_check" CHECK ("basis" in ('per_claim', 'per_day', 'per_month')),
	CONSTRAINT "expense_policy_limits_on_breach_check" CHECK ("on_breach" in ('block', 'escalate')),
	CONSTRAINT "expense_policy_limits_limit_check" CHECK ("limit_npr" > 0),
	CONSTRAINT "expense_policy_limits_dates_check" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
	CONSTRAINT "expense_policy_limits_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "expense_policy_limits_tenant_org_category_idx" ON "app"."expense_policy_limits" USING btree ("tenant_id", "organization_id", "category_id");
--> statement-breakpoint
CREATE TABLE "app"."expense_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"cost_center_id" uuid NOT NULL,
	"project_id" uuid,
	"advance_id" uuid,
	"total_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"reimbursable_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"advance_applied_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"payable_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"over_policy" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"approval_request_id" uuid,
	"filed_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_claims_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "expense_claims_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claims_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "expense_claims_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "expense_claims_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "expense_claims_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claims_cost_center_fk" FOREIGN KEY ("tenant_id", "organization_id", "cost_center_id") REFERENCES "app"."cost_centers"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claims_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claims_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claims_filed_by_user_fk" FOREIGN KEY ("tenant_id", "filed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "expense_claims_status_check" CHECK ("status" in ('draft', 'submitted', 'returned', 'rejected', 'cancelled', 'approved', 'settled', 'paid')),
	CONSTRAINT "expense_claims_amounts_check" CHECK ("total_npr" >= 0 AND "reimbursable_npr" >= 0 AND "reimbursable_npr" <= "total_npr" AND "advance_applied_npr" >= 0 AND "payable_npr" >= 0 AND "payable_npr" = "reimbursable_npr" - "advance_applied_npr"),
	CONSTRAINT "expense_claims_purpose_check" CHECK (length(btrim("purpose")) BETWEEN 1 AND 500),
	CONSTRAINT "expense_claims_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "expense_claims_tenant_org_employee_idx" ON "app"."expense_claims" USING btree ("tenant_id", "organization_id", "employee_id", "created_at");
--> statement-breakpoint
CREATE INDEX "expense_claims_tenant_org_status_idx" ON "app"."expense_claims" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
CREATE INDEX "expense_claims_tenant_org_advance_idx" ON "app"."expense_claims" USING btree ("tenant_id", "organization_id", "advance_id") WHERE "advance_id" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE "app"."expense_claim_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"expense_date" date NOT NULL,
	"category_id" uuid NOT NULL,
	"merchant" text,
	"description" text,
	"payment_method" text NOT NULL,
	"currency" char(3) DEFAULT 'NPR' NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"tax_amount" numeric(18, 2) DEFAULT 0 NOT NULL,
	"fx_rate" numeric(18, 6) NOT NULL,
	"fx_rate_date" date NOT NULL,
	"fx_rate_source" text NOT NULL,
	"amount_npr" numeric(18, 2) NOT NULL,
	"cost_center_id" uuid,
	"project_id" uuid,
	"reimbursable" boolean DEFAULT true NOT NULL,
	"policy_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_claim_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "expense_claim_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claim_lines_tenant_org_claim_line_no_unique" UNIQUE("tenant_id", "organization_id", "claim_id", "line_no"),
	CONSTRAINT "expense_claim_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "expense_claim_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "expense_claim_lines_claim_fk" FOREIGN KEY ("tenant_id", "organization_id", "claim_id") REFERENCES "app"."expense_claims"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claim_lines_category_fk" FOREIGN KEY ("tenant_id", "organization_id", "category_id") REFERENCES "app"."expense_categories"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claim_lines_cost_center_fk" FOREIGN KEY ("tenant_id", "organization_id", "cost_center_id") REFERENCES "app"."cost_centers"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claim_lines_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claim_lines_payment_method_check" CHECK ("payment_method" in ('cash', 'personal_card', 'bank_transfer', 'wallet', 'company_paid')),
	CONSTRAINT "expense_claim_lines_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "expense_claim_lines_amount_check" CHECK ("amount" > 0 AND "tax_amount" >= 0 AND "tax_amount" <= "amount" AND "amount_npr" > 0 AND "fx_rate" > 0),
	CONSTRAINT "expense_claim_lines_company_paid_check" CHECK ("payment_method" <> 'company_paid' OR NOT "reimbursable"),
	CONSTRAINT "expense_claim_lines_line_no_check" CHECK ("line_no" >= 1)
);
--> statement-breakpoint
CREATE TABLE "app"."expense_claim_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_claim_receipts_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "expense_claim_receipts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_claim_receipts_tenant_org_line_document_unique" UNIQUE("tenant_id", "organization_id", "line_id", "document_id"),
	CONSTRAINT "expense_claim_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "expense_claim_receipts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "expense_claim_receipts_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "line_id") REFERENCES "app"."expense_claim_lines"("tenant_id", "organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "expense_claim_receipts_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id")
);
--> statement-breakpoint
SELECT audit.attach('app.expense_categories');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.expense_categories');
--> statement-breakpoint
SELECT audit.attach('app.expense_policy_limits');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.expense_policy_limits');
--> statement-breakpoint
SELECT audit.attach('app.expense_claims');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.expense_claims');
--> statement-breakpoint
SELECT audit.attach('app.expense_claim_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.expense_claim_lines');
--> statement-breakpoint
SELECT audit.attach('app.expense_claim_receipts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.expense_claim_receipts');
