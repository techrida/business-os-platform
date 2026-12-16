-- 0610_bank_statements (P7 unit F18): bank statement import. One import profile per bank account (column map), one
-- row per uploaded statement (the preview rows live in rows until import, discard or expiry), and the imported lines
-- with a dedupe hash so a line is stored once per account.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."bank_import_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"column_map" jsonb NOT NULL,
	"date_format" text NOT NULL,
	"amount_style" text NOT NULL,
	"header_rows" integer DEFAULT 1 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_import_profiles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "bank_import_profiles_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "bank_import_profiles_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_import_profiles_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_import_profiles_amount_style_check" CHECK ("amount_style" in ('two_columns', 'signed')),
	CONSTRAINT "bank_import_profiles_version_check" CHECK ("version" >= 1),
	CONSTRAINT "bank_import_profiles_tenant_org_account_unique" UNIQUE("tenant_id", "organization_id", "bank_account_id"),
	CONSTRAINT "bank_import_profiles_header_rows_check" CHECK ("header_rows" BETWEEN 0 AND 20)
);
--> statement-breakpoint
CREATE TABLE "app"."bank_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"opening_balance" numeric(18, 2),
	"closing_balance" numeric(18, 2),
	"document_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"status" text DEFAULT 'previewed' NOT NULL,
	"row_count" integer DEFAULT 0 NOT NULL,
	"duplicate_count" integer DEFAULT 0 NOT NULL,
	"rows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"imported_by" uuid,
	"imported_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_statements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "bank_statements_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "bank_statements_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_statements_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_statements_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_statements_status_check" CHECK ("status" in ('previewed', 'imported', 'discarded', 'expired')),
	CONSTRAINT "bank_statements_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "bank_statements_imported_by_user_fk" FOREIGN KEY ("tenant_id", "imported_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "bank_statements_dates_check" CHECK ("to_date" >= "from_date"),
	CONSTRAINT "bank_statements_imported_check" CHECK (("status" = 'imported') = ("imported_at" IS NOT NULL AND "imported_by" IS NOT NULL)),
	CONSTRAINT "bank_statements_rows_check" CHECK (jsonb_typeof("rows") = 'array'),
	CONSTRAINT "bank_statements_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "bank_statements_tenant_org_account_idx" ON "app"."bank_statements" USING btree ("tenant_id","organization_id","bank_account_id","to_date");
--> statement-breakpoint
CREATE INDEX "bank_statements_previewed_created_idx" ON "app"."bank_statements" USING btree ("created_at") WHERE "status" = 'previewed';
--> statement-breakpoint
CREATE TABLE "app"."bank_statement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"statement_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"txn_date" date NOT NULL,
	"value_date" date,
	"description" text NOT NULL,
	"reference" text,
	"debit" numeric(18, 2) DEFAULT 0 NOT NULL,
	"credit" numeric(18, 2) DEFAULT 0 NOT NULL,
	"balance" numeric(18, 2),
	"dedupe_hash" text NOT NULL,
	"match_state" text DEFAULT 'unmatched' NOT NULL,
	"excluded_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_statement_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "bank_statement_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "bank_statement_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_statement_lines_statement_fk" FOREIGN KEY ("tenant_id", "organization_id", "statement_id") REFERENCES "app"."bank_statements"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_statement_lines_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_statement_lines_match_state_check" CHECK ("match_state" in ('unmatched', 'matched', 'excluded')),
	CONSTRAINT "bank_statement_lines_tenant_org_account_hash_unique" UNIQUE("tenant_id", "organization_id", "bank_account_id", "dedupe_hash"),
	CONSTRAINT "bank_statement_lines_tenant_org_statement_line_no_unique" UNIQUE("tenant_id", "organization_id", "statement_id", "line_no"),
	CONSTRAINT "bank_statement_lines_amounts_check" CHECK ("debit" >= 0 AND "credit" >= 0 AND ("debit" = 0 OR "credit" = 0))
);
--> statement-breakpoint
CREATE INDEX "bank_statement_lines_tenant_org_account_date_idx" ON "app"."bank_statement_lines" USING btree ("tenant_id","organization_id","bank_account_id","txn_date");
--> statement-breakpoint
SELECT audit.attach('app.bank_import_profiles');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.bank_import_profiles');
--> statement-breakpoint
SELECT audit.attach('app.bank_statements', ARRAY['rows']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.bank_statements');
--> statement-breakpoint
SELECT audit.attach('app.bank_statement_lines', ARRAY['description', 'reference']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.bank_statement_lines')
