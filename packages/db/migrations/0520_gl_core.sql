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
