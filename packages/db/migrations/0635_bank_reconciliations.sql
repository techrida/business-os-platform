-- 0635_bank_reconciliations (P7 unit F19): a bank reconciliation of one company bank account on one date, the
-- groups of statement lines and journal lines matched in it, and the items of each group. One open (not approved)
-- reconciliation per account. Nothing existing is changed and no row is written.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."bank_reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"as_of_date" date NOT NULL,
	"statement_balance" numeric(18, 2) NOT NULL,
	"book_balance" numeric(18, 2) NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"prepared_by" uuid NOT NULL,
	"approval_request_id" uuid,
	"approved_at" timestamp with time zone,
	"reopen_reason" text,
	"snapshot" jsonb,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_reconciliations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "bank_reconciliations_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "bank_reconciliations_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_reconciliations_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_reconciliations_status_check" CHECK ("status" in ('in_progress', 'pending_approval', 'approved')),
	CONSTRAINT "bank_reconciliations_prepared_by_user_fk" FOREIGN KEY ("tenant_id", "prepared_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "bank_reconciliations_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_reconciliations_version_check" CHECK ("version" >= 1),
	CONSTRAINT "bank_reconciliations_approved_check" CHECK (("status" = 'approved') = ("approved_at" IS NOT NULL) AND ("status" = 'approved') = ("snapshot" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "bank_reconciliations_tenant_org_account_open_unique" ON "app"."bank_reconciliations" USING btree ("tenant_id","organization_id","bank_account_id") WHERE "status" <> 'approved';
--> statement-breakpoint
CREATE INDEX "bank_reconciliations_tenant_org_account_date_idx" ON "app"."bank_reconciliations" USING btree ("tenant_id","organization_id","bank_account_id","as_of_date");
--> statement-breakpoint
SELECT audit.attach('app.bank_reconciliations');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.bank_reconciliations');
--> statement-breakpoint
CREATE TABLE "app"."bank_match_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"reconciliation_id" uuid NOT NULL,
	"status" text DEFAULT 'matched' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_match_groups_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "bank_match_groups_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "bank_match_groups_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_match_groups_reconciliation_fk" FOREIGN KEY ("tenant_id", "organization_id", "reconciliation_id") REFERENCES "app"."bank_reconciliations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_match_groups_status_check" CHECK ("status" in ('matched', 'unmatched')),
	CONSTRAINT "bank_match_groups_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id")
);
--> statement-breakpoint
CREATE INDEX "bank_match_groups_tenant_org_reconciliation_idx" ON "app"."bank_match_groups" USING btree ("tenant_id","organization_id","reconciliation_id");
--> statement-breakpoint
SELECT audit.attach('app.bank_match_groups');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.bank_match_groups');
--> statement-breakpoint
CREATE TABLE "app"."bank_match_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"statement_line_id" uuid,
	"journal_line_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_match_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "bank_match_items_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "bank_match_items_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_match_items_group_fk" FOREIGN KEY ("tenant_id", "organization_id", "group_id") REFERENCES "app"."bank_match_groups"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_match_items_statement_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "statement_line_id") REFERENCES "app"."bank_statement_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_match_items_journal_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "journal_line_id") REFERENCES "app"."journal_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_match_items_side_check" CHECK (num_nonnulls("statement_line_id", "journal_line_id") = 1)
);
--> statement-breakpoint
CREATE INDEX "bank_match_items_tenant_org_group_idx" ON "app"."bank_match_items" USING btree ("tenant_id","organization_id","group_id");
--> statement-breakpoint
CREATE INDEX "bank_match_items_tenant_org_statement_line_idx" ON "app"."bank_match_items" USING btree ("tenant_id","organization_id","statement_line_id");
--> statement-breakpoint
CREATE INDEX "bank_match_items_tenant_org_journal_line_idx" ON "app"."bank_match_items" USING btree ("tenant_id","organization_id","journal_line_id");
--> statement-breakpoint
SELECT audit.attach('app.bank_match_items');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.bank_match_items');
