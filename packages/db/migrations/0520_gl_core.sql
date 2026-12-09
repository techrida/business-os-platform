-- 0520_gl_core (P7 unit F03): the general ledger core tables. gl_accounts is the chart of accounts,
-- gl_account_roles says which account plays a named role from a date, gl_account_links says which account a
-- record of another module posts to, journals is one posting (the header) and journal_lines its debit and
-- credit lines. Nothing existing is changed and no row is written. The rules on journals and journal_lines
-- (balance, append-only, same transaction, closed period, account match) are in 0521_gl_core_rules.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."gl_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"parent_id" uuid,
	"is_postable" boolean DEFAULT true NOT NULL,
	"is_control" boolean DEFAULT false NOT NULL,
	"normal_side" text NOT NULL,
	"currency" char(3),
	"cash_flow_tag" text,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"is_example" boolean DEFAULT false NOT NULL,
	"signoff_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gl_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "gl_accounts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "gl_accounts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "gl_accounts_type_check" CHECK ("type" in ('asset', 'liability', 'equity', 'income', 'expense')),
	CONSTRAINT "gl_accounts_parent_fk" FOREIGN KEY ("tenant_id", "organization_id", "parent_id") REFERENCES "app"."gl_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "gl_accounts_normal_side_check" CHECK ("normal_side" in ('debit', 'credit')),
	CONSTRAINT "gl_accounts_cash_flow_tag_check" CHECK ("cash_flow_tag" in ('operating', 'investing', 'financing', 'cash')),
	CONSTRAINT "gl_accounts_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "gl_accounts_signoff_fk" FOREIGN KEY ("tenant_id", "organization_id", "signoff_id") REFERENCES "app"."adviser_signoffs"("tenant_id", "organization_id", "id"),
	CONSTRAINT "gl_accounts_version_check" CHECK ("version" >= 1),
	CONSTRAINT "gl_accounts_code_check" CHECK (btrim("code") <> ''),
	CONSTRAINT "gl_accounts_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "gl_accounts_currency_check" CHECK ("currency" IS NULL OR "currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "gl_accounts_period_check" CHECK ("effective_to" IS NULL OR "effective_to" > "effective_from"),
	CONSTRAINT "gl_accounts_retired_at_check" CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "gl_accounts_control_check" CHECK (NOT "is_control" OR "is_postable")
);
--> statement-breakpoint
-- Codes are typed by people, so "1100" in two letter cases must not both exist in one entity.
CREATE UNIQUE INDEX "gl_accounts_tenant_org_code_unique" ON "app"."gl_accounts" USING btree ("tenant_id","organization_id",lower("code"));
--> statement-breakpoint
SELECT audit.attach('app.gl_accounts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.gl_accounts');
--> statement-breakpoint
CREATE TABLE "app"."gl_account_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"role_key" text NOT NULL,
	"gl_account_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gl_account_roles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "gl_account_roles_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "gl_account_roles_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "gl_account_roles_gl_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "gl_account_id") REFERENCES "app"."gl_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "gl_account_roles_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "gl_account_roles_tenant_org_role_from_unique" UNIQUE("tenant_id", "organization_id", "role_key", "effective_from"),
	CONSTRAINT "gl_account_roles_role_key_check" CHECK ("role_key" ~ '^[a-z][a-z0-9_]*$')
);
--> statement-breakpoint
CREATE INDEX "gl_account_roles_tenant_org_account_idx" ON "app"."gl_account_roles" USING btree ("tenant_id","organization_id","gl_account_id");
--> statement-breakpoint
SELECT audit.attach('app.gl_account_roles');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.gl_account_roles');
--> statement-breakpoint
-- A role change is a new row with a later effective_from, never an edit.
CREATE TRIGGER "gl_account_roles_append_only" BEFORE UPDATE OR DELETE ON "app"."gl_account_roles"
FOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "app"."gl_account_roles" FROM "bos_app";
--> statement-breakpoint
CREATE TABLE "app"."gl_account_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"gl_account_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gl_account_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "gl_account_links_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "gl_account_links_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "gl_account_links_gl_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "gl_account_id") REFERENCES "app"."gl_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "gl_account_links_version_check" CHECK ("version" >= 1),
	CONSTRAINT "gl_account_links_tenant_org_owner_purpose_unique" UNIQUE("tenant_id", "organization_id", "owner_type", "owner_id", "purpose"),
	CONSTRAINT "gl_account_links_owner_type_check" CHECK ("owner_type" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "gl_account_links_purpose_check" CHECK ("purpose" ~ '^[a-z][a-z0-9_]*$')
);
--> statement-breakpoint
CREATE INDEX "gl_account_links_tenant_org_account_idx" ON "app"."gl_account_links" USING btree ("tenant_id","organization_id","gl_account_id");
--> statement-breakpoint
SELECT audit.attach('app.gl_account_links');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.gl_account_links');
--> statement-breakpoint
CREATE TABLE "app"."journals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"posting_event_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"number" text,
	"seq" bigint,
	"fiscal_year" text,
	"fiscal_period_id" uuid,
	"accounting_date" date NOT NULL,
	"document_date" date NOT NULL,
	"journal_type" text NOT NULL,
	"reverses_journal_id" uuid,
	"rule_set_id" uuid,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"source_number" text,
	"memo" text,
	"total_npr" numeric(18, 2) NOT NULL,
	"posted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_xid" xid8 DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "journals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "journals_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "journals_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "journals_posting_event_fk" FOREIGN KEY ("tenant_id", "organization_id", "posting_event_id") REFERENCES "app"."posting_events"("tenant_id", "organization_id", "id"),
	CONSTRAINT "journals_fiscal_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "fiscal_period_id") REFERENCES "app"."fiscal_periods"("tenant_id", "organization_id", "id"),
	CONSTRAINT "journals_journal_type_check" CHECK ("journal_type" in ('system', 'manual', 'opening', 'reversal', 'revaluation', 'depreciation', 'payroll', 'closing')),
	CONSTRAINT "journals_reverses_journal_fk" FOREIGN KEY ("tenant_id", "organization_id", "reverses_journal_id") REFERENCES "app"."journals"("tenant_id", "organization_id", "id"),
	CONSTRAINT "journals_posted_by_user_fk" FOREIGN KEY ("tenant_id", "posted_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "journals_tenant_org_event_generation_revision_unique" UNIQUE("tenant_id", "organization_id", "posting_event_id", "generation", "revision"),
	CONSTRAINT "journals_tenant_reverses_unique" UNIQUE("tenant_id", "reverses_journal_id"),
	CONSTRAINT "journals_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "journals_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "seq"),
	CONSTRAINT "journals_tenant_org_id_date_generation_unique" UNIQUE("tenant_id", "organization_id", "id", "accounting_date", "generation"),
	CONSTRAINT "journals_generation_check" CHECK ("generation" >= 1),
	CONSTRAINT "journals_revision_check" CHECK ("revision" >= 1),
	CONSTRAINT "journals_total_npr_check" CHECK ("total_npr" > 0 AND "total_npr" <> 'NaN'),
	CONSTRAINT "journals_number_complete_check" CHECK (("number" IS NULL) = ("seq" IS NULL) AND ("number" IS NULL) = ("fiscal_year" IS NULL)),
	CONSTRAINT "journals_number_format_check" CHECK ("number" IS NULL OR ("number" LIKE 'JV-%' AND "seq" >= 1)),
	CONSTRAINT "journals_reversal_check" CHECK ("reverses_journal_id" IS NULL OR "journal_type" = 'reversal')
);
--> statement-breakpoint
CREATE INDEX "journals_tenant_org_generation_date_idx" ON "app"."journals" USING btree ("tenant_id","organization_id","generation","accounting_date");
--> statement-breakpoint
SELECT audit.attach('app.journals');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.journals');
--> statement-breakpoint
-- journal_lines_journal_fk ties a line to its header's date and generation as well as its id, so a balanced
-- journal can never be split across dates or generations (journals_tenant_org_id_date_generation_unique exists
-- only as the target of that key).
CREATE TABLE "app"."journal_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"journal_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"gl_account_id" uuid NOT NULL,
	"debit_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"credit_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"currency" char(3) NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"fx_rate" numeric(18, 6) NOT NULL,
	"component_key" text,
	"accounting_date" date NOT NULL,
	"generation" integer NOT NULL,
	"customer_party_id" uuid,
	"customer_party_kind" text GENERATED ALWAYS AS ('customer') STORED,
	"vendor_party_id" uuid,
	"vendor_party_kind" text GENERATED ALWAYS AS ('vendor') STORED,
	"employee_id" uuid,
	"project_id" uuid,
	"cost_center_id" uuid,
	"department_id" uuid,
	"tax_code_id" uuid,
	"withholding_code_id" uuid,
	"bank_account_id" uuid,
	"cash_account_id" uuid,
	"asset_id" uuid,
	"open_item_id" uuid,
	"memo" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "journal_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "journal_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "journal_lines_gl_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "gl_account_id") REFERENCES "app"."gl_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "journal_lines_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "journal_lines_cost_center_fk" FOREIGN KEY ("tenant_id", "organization_id", "cost_center_id") REFERENCES "app"."cost_centers"("tenant_id", "organization_id", "id"),
	CONSTRAINT "journal_lines_department_fk" FOREIGN KEY ("tenant_id", "organization_id", "department_id") REFERENCES "app"."departments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "journal_lines_tax_code_fk" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "app"."tax_codes"("tenant_id", "id"),
	CONSTRAINT "journal_lines_withholding_code_fk" FOREIGN KEY ("tenant_id", "withholding_code_id") REFERENCES "app"."withholding_codes"("tenant_id", "id"),
	CONSTRAINT "journal_lines_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "journal_lines_open_item_fk" FOREIGN KEY ("tenant_id", "organization_id", "open_item_id") REFERENCES "app"."open_items"("tenant_id", "organization_id", "id"),
	CONSTRAINT "journal_lines_tenant_org_journal_line_no_unique" UNIQUE("tenant_id", "organization_id", "journal_id", "line_no"),
	CONSTRAINT "journal_lines_journal_fk" FOREIGN KEY ("tenant_id", "organization_id", "journal_id", "accounting_date", "generation") REFERENCES "app"."journals"("tenant_id", "organization_id", "id", "accounting_date", "generation"),
	CONSTRAINT "journal_lines_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "journal_lines_vendor_party_fk" FOREIGN KEY ("tenant_id", "vendor_party_id", "vendor_party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "journal_lines_amounts_check" CHECK (("debit_npr" > 0 AND "credit_npr" = 0) OR ("credit_npr" > 0 AND "debit_npr" = 0)),
	CONSTRAINT "journal_lines_finite_check" CHECK ("debit_npr" <> 'NaN' AND "credit_npr" <> 'NaN' AND "amount" <> 'NaN' AND "fx_rate" <> 'NaN'),
	CONSTRAINT "journal_lines_amount_check" CHECK ("amount" >= 0),
	CONSTRAINT "journal_lines_fx_rate_check" CHECK ("fx_rate" > 0),
	CONSTRAINT "journal_lines_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "journal_lines_line_no_check" CHECK ("line_no" >= 1),
	CONSTRAINT "journal_lines_party_check" CHECK ("customer_party_id" IS NULL OR "vendor_party_id" IS NULL)
);
--> statement-breakpoint
CREATE INDEX "journal_lines_tenant_org_account_date_idx" ON "app"."journal_lines" USING btree ("tenant_id","organization_id","gl_account_id","accounting_date");
--> statement-breakpoint
CREATE INDEX "journal_lines_tenant_customer_party_idx" ON "app"."journal_lines" USING btree ("tenant_id","customer_party_id");
--> statement-breakpoint
CREATE INDEX "journal_lines_tenant_vendor_party_idx" ON "app"."journal_lines" USING btree ("tenant_id","vendor_party_id");
--> statement-breakpoint
CREATE INDEX "journal_lines_tenant_org_open_item_idx" ON "app"."journal_lines" USING btree ("tenant_id","organization_id","open_item_id");
--> statement-breakpoint
CREATE INDEX "journal_lines_tenant_org_project_idx" ON "app"."journal_lines" USING btree ("tenant_id","organization_id","project_id");
--> statement-breakpoint
SELECT audit.attach('app.journal_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.journal_lines');
