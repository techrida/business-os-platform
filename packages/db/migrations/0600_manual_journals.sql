-- 0600_manual_journals (P7 unit F10): manual journals typed by an accountant, approved by another person, then
-- recorded as a finance.manual_journal.posted posting event. A draft may be unbalanced; submit refuses it.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."manual_journals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text,
	"seq" bigint,
	"fiscal_year" text,
	"kind" text NOT NULL,
	"accounting_date" date NOT NULL,
	"memo" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"reverses_manual_journal_id" uuid,
	"auto_reverse_on" date,
	"approval_request_id" uuid,
	"prepared_by" uuid NOT NULL,
	"total_npr" numeric(18, 2),
	"submitted_at" timestamp with time zone,
	"posted_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manual_journals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "manual_journals_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "manual_journals_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "manual_journals_kind_check" CHECK ("kind" in ('adjustment', 'accrual', 'reclass', 'opening')),
	CONSTRAINT "manual_journals_status_check" CHECK ("status" in ('draft', 'pending_approval', 'posted', 'rejected', 'discarded', 'reversed')),
	CONSTRAINT "manual_journals_reverses_manual_journal_fk" FOREIGN KEY ("tenant_id", "organization_id", "reverses_manual_journal_id") REFERENCES "app"."manual_journals"("tenant_id", "organization_id", "id"),
	CONSTRAINT "manual_journals_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "manual_journals_prepared_by_user_fk" FOREIGN KEY ("tenant_id", "prepared_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "manual_journals_version_check" CHECK ("version" >= 1),
	CONSTRAINT "manual_journals_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "manual_journals_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "seq"),
	CONSTRAINT "manual_journals_tenant_reverses_unique" UNIQUE("tenant_id", "reverses_manual_journal_id"),
	CONSTRAINT "manual_journals_memo_check" CHECK (btrim("memo") <> ''),
	CONSTRAINT "manual_journals_number_complete_check" CHECK (("number" IS NULL) = ("seq" IS NULL) AND ("number" IS NULL) = ("fiscal_year" IS NULL)),
	CONSTRAINT "manual_journals_number_format_check" CHECK ("number" IS NULL OR ("number" LIKE 'MJ-%' AND "seq" >= 1)),
	CONSTRAINT "manual_journals_number_status_check" CHECK ("status" in ('draft', 'discarded') OR "number" IS NOT NULL),
	CONSTRAINT "manual_journals_posted_check" CHECK (("status" in ('posted', 'reversed')) = ("posted_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "manual_journals_tenant_org_status_idx" ON "app"."manual_journals" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
CREATE TABLE "app"."manual_journal_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"manual_journal_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"gl_account_id" uuid NOT NULL,
	"side" text NOT NULL,
	"currency" char(3) NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"fx_rate" numeric(18, 6) NOT NULL,
	"amount_npr" numeric(18, 2) NOT NULL,
	"customer_party_id" uuid,
	"customer_party_kind" text GENERATED ALWAYS AS ('customer') STORED,
	"vendor_party_id" uuid,
	"vendor_party_kind" text GENERATED ALWAYS AS ('vendor') STORED,
	"project_id" uuid,
	"cost_center_id" uuid,
	"department_id" uuid,
	"memo" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manual_journal_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "manual_journal_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "manual_journal_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "manual_journal_lines_manual_journal_fk" FOREIGN KEY ("tenant_id", "organization_id", "manual_journal_id") REFERENCES "app"."manual_journals"("tenant_id", "organization_id", "id"),
	CONSTRAINT "manual_journal_lines_gl_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "gl_account_id") REFERENCES "app"."gl_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "manual_journal_lines_side_check" CHECK ("side" in ('debit', 'credit')),
	CONSTRAINT "manual_journal_lines_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "manual_journal_lines_cost_center_fk" FOREIGN KEY ("tenant_id", "organization_id", "cost_center_id") REFERENCES "app"."cost_centers"("tenant_id", "organization_id", "id"),
	CONSTRAINT "manual_journal_lines_department_fk" FOREIGN KEY ("tenant_id", "organization_id", "department_id") REFERENCES "app"."departments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "manual_journal_lines_tenant_org_journal_line_no_unique" UNIQUE("tenant_id", "organization_id", "manual_journal_id", "line_no"),
	CONSTRAINT "manual_journal_lines_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "manual_journal_lines_vendor_party_fk" FOREIGN KEY ("tenant_id", "vendor_party_id", "vendor_party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "manual_journal_lines_amount_check" CHECK ("amount" > 0 AND "amount_npr" > 0),
	CONSTRAINT "manual_journal_lines_fx_rate_check" CHECK ("fx_rate" > 0),
	CONSTRAINT "manual_journal_lines_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "manual_journal_lines_line_no_check" CHECK ("line_no" >= 1)
);
--> statement-breakpoint
CREATE INDEX "manual_journal_lines_tenant_customer_party_idx" ON "app"."manual_journal_lines" USING btree ("tenant_id","customer_party_id");
--> statement-breakpoint
CREATE INDEX "manual_journal_lines_tenant_vendor_party_idx" ON "app"."manual_journal_lines" USING btree ("tenant_id","vendor_party_id");
--> statement-breakpoint
SELECT audit.attach('app.manual_journals');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.manual_journals');
--> statement-breakpoint
SELECT audit.attach('app.manual_journal_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.manual_journal_lines');
