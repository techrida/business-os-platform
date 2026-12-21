-- 0981_party_unified_schema: one organization table (parties), multi-role parties (party_roles), unified
-- contacts/phones/emails, and legacy number aliases. Expands and backfills; 0982 removes the old split tables.
--
-- Preserves every parties.id, customers.id, vendors.id, customer_contacts.id, vendor_contacts.id and phone id.
-- Existing role FKs are retargeted from parties(tenant_id, id, kind) to party_roles(tenant_id, party_id, role)
-- before parties.kind changes meaning from the role to the legal form.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0981', true),
	set_config('bos.correlation_id', 'migration-0981:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

-- Preflight: R-1 makes pan_vat_no unique per tenant when present. A duplicate across customers and vendors (or
-- created by upper/trim) aborts cleanly before any schema change; the migrator's transaction rolls back.
DO $$
DECLARE
	v_dups text;
BEGIN
	SELECT string_agg(
		format('tenant %s pan_vat_no %s (%s)', d."tenant_id", d."pan_norm", d."owners"),
		'; ' ORDER BY d."tenant_id", d."pan_norm")
	  INTO v_dups
	  FROM (
		SELECT s."tenant_id", s."pan_norm", string_agg(s."owner", ', ' ORDER BY s."owner") AS "owners"
		  FROM (
			SELECT "tenant_id", upper(btrim("pan_vat_no")) AS "pan_norm", 'customer ' || "id"::text AS "owner"
			  FROM "app"."customers"
			 WHERE "pan_vat_no" IS NOT NULL
			UNION ALL
			SELECT "tenant_id", upper(btrim("pan")) AS "pan_norm", 'vendor ' || "id"::text AS "owner"
			  FROM "app"."vendors"
			 WHERE "pan" IS NOT NULL
		  ) s
		 GROUP BY s."tenant_id", s."pan_norm"
		HAVING count(*) > 1
	  ) d;
	IF v_dups IS NOT NULL THEN
		RAISE EXCEPTION '0981: duplicate PAN/VAT across customers and vendors by (tenant_id, upper(trim(pan_vat_no))): %', v_dups;
	END IF;
END;
$$;
--> statement-breakpoint

-- Parent keys for the new tables and profile FKs: (tenant_id, id) on parties.
ALTER TABLE "app"."parties" ADD CONSTRAINT "parties_tenant_id_unique" UNIQUE("tenant_id", "id");
--> statement-breakpoint

-- parties becomes the organization master: name -> legal_name, role kind -> legal form kind.
ALTER TABLE "app"."parties" ALTER COLUMN "kind" SET DEFAULT 'company';
--> statement-breakpoint
ALTER TABLE "app"."parties" DROP CONSTRAINT "parties_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."parties" RENAME COLUMN "name" TO "legal_name";
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD COLUMN "website" text;
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD COLUMN "pan_vat_no" text;
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD COLUMN "industry" text;
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD COLUMN "vat_registered" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD COLUMN "address_line" text;
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD COLUMN "address_city" text;
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD COLUMN "country" char(2) DEFAULT 'NP' NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD COLUMN "default_currency" char(3);
--> statement-breakpoint

-- app.party_roles: the role authority (at most one customer, vendor, partner row per party).
CREATE TABLE "app"."party_roles" (
	"tenant_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "party_roles_pk" PRIMARY KEY ("tenant_id", "party_id", "role"),
	CONSTRAINT "party_roles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "party_roles_party_fk" FOREIGN KEY ("tenant_id", "party_id") REFERENCES "app"."parties"("tenant_id", "id") ON DELETE CASCADE,
	CONSTRAINT "party_roles_role_check" CHECK ("role" in ('customer', 'vendor', 'partner'))
);
--> statement-breakpoint
CREATE INDEX "party_roles_tenant_role_idx" ON "app"."party_roles" USING btree ("tenant_id", "role");
--> statement-breakpoint

-- app.party_aliases: every old customer number / party code stays searchable after parties.code becomes PTY-...
CREATE TABLE "app"."party_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"code" text NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "party_aliases_tenant_code_unique" UNIQUE("tenant_id", "code"),
	CONSTRAINT "party_aliases_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "party_aliases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "party_aliases_party_fk" FOREIGN KEY ("tenant_id", "party_id") REFERENCES "app"."parties"("tenant_id", "id") ON DELETE CASCADE,
	CONSTRAINT "party_aliases_kind_check" CHECK ("kind" in ('customer_number', 'vendor_code', 'legacy'))
);
--> statement-breakpoint
CREATE INDEX "party_aliases_tenant_party_idx" ON "app"."party_aliases" USING btree ("tenant_id", "party_id");
--> statement-breakpoint
CREATE INDEX "party_aliases_code_trgm_idx" ON "app"."party_aliases" USING gin ("code" gin_trgm_ops);
--> statement-breakpoint

-- app.party_contacts: the shared people of a party, with per-role contact flags (R-4).
CREATE TABLE "app"."party_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"title" text,
	"email_norm" text,
	"country" char(2) DEFAULT 'NP' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"receives_billing" boolean DEFAULT false NOT NULL,
	"receives_procurement" boolean DEFAULT false NOT NULL,
	"portal_contact" boolean DEFAULT false NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" uuid,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "party_contacts_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "party_contacts_tenant_party_id_unique" UNIQUE("tenant_id", "party_id", "id"),
	CONSTRAINT "party_contacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "party_contacts_party_fk" FOREIGN KEY ("tenant_id", "party_id") REFERENCES "app"."parties"("tenant_id", "id"),
	CONSTRAINT "party_contacts_removed_by_fk" FOREIGN KEY ("tenant_id", "removed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "party_contacts_email_norm_check" CHECK ("email_norm" IS NULL OR "email_norm" = lower(btrim("email_norm"))),
	CONSTRAINT "party_contacts_country_check" CHECK ("country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "party_contacts_removed_check" CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL)),
	CONSTRAINT "party_contacts_removed_primary_check" CHECK ("removed_at" IS NULL OR NOT "is_primary"),
	CONSTRAINT "party_contacts_sort_order_check" CHECK ("sort_order" >= 0),
	CONSTRAINT "party_contacts_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "party_contacts_tenant_party_primary_unique" ON "app"."party_contacts" USING btree ("tenant_id", "party_id") WHERE "is_primary";
--> statement-breakpoint
CREATE INDEX "party_contacts_tenant_party_idx" ON "app"."party_contacts" USING btree ("tenant_id", "party_id");
--> statement-breakpoint
CREATE INDEX "party_contacts_tenant_email_norm_idx" ON "app"."party_contacts" USING btree ("tenant_id", "email_norm");
--> statement-breakpoint
CREATE INDEX "party_contacts_full_name_trgm_idx" ON "app"."party_contacts" USING gin ("full_name" gin_trgm_ops);
--> statement-breakpoint

-- app.party_contact_phones: all numbers, id and owner preserved from the customer and vendor phone tables.
CREATE TABLE "app"."party_contact_phones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"country" char(2) NOT NULL,
	"e164" text NOT NULL,
	"label" text,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "party_contact_phones_owner_e164_unique" UNIQUE("tenant_id", "contact_id", "e164"),
	CONSTRAINT "party_contact_phones_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "party_contact_phones_contact_fk" FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "app"."party_contacts"("tenant_id", "id") ON DELETE CASCADE,
	CONSTRAINT "party_contact_phones_country_check" CHECK ("country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "party_contact_phones_e164_check" CHECK ("e164" ~ '^\+[1-9][0-9]{6,14}$'),
	CONSTRAINT "party_contact_phones_label_check" CHECK ("label" in ('mobile', 'work', 'home', 'landline')),
	CONSTRAINT "party_contact_phones_sort_order_check" CHECK ("sort_order" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "party_contact_phones_owner_primary_unique" ON "app"."party_contact_phones" USING btree ("tenant_id", "contact_id") WHERE "is_primary";
--> statement-breakpoint
CREATE INDEX "party_contact_phones_tenant_e164_idx" ON "app"."party_contact_phones" USING btree ("tenant_id", "e164");
--> statement-breakpoint

-- app.party_contact_emails: the shared email table with labels (work | personal | billing | other).
CREATE TABLE "app"."party_contact_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"email_norm" text NOT NULL,
	"label" text,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "party_contact_emails_owner_email_unique" UNIQUE("tenant_id", "contact_id", "email_norm"),
	CONSTRAINT "party_contact_emails_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "party_contact_emails_contact_fk" FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "app"."party_contacts"("tenant_id", "id") ON DELETE CASCADE,
	CONSTRAINT "party_contact_emails_email_norm_check" CHECK ("email_norm" = lower(btrim("email_norm"))),
	CONSTRAINT "party_contact_emails_label_check" CHECK ("label" in ('work', 'personal', 'billing', 'other')),
	CONSTRAINT "party_contact_emails_sort_order_check" CHECK ("sort_order" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "party_contact_emails_owner_primary_unique" ON "app"."party_contact_emails" USING btree ("tenant_id", "contact_id") WHERE "is_primary";
--> statement-breakpoint
CREATE INDEX "party_contact_emails_tenant_email_norm_idx" ON "app"."party_contact_emails" USING btree ("tenant_id", "email_norm");
--> statement-breakpoint

SELECT audit.attach('app.party_roles');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.party_roles');
--> statement-breakpoint
SELECT audit.attach('app.party_aliases');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.party_aliases');
--> statement-breakpoint
SELECT audit.attach('app.party_contacts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.party_contacts');
--> statement-breakpoint
SELECT audit.attach('app.party_contact_phones');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.party_contact_phones');
--> statement-breakpoint
SELECT audit.attach('app.party_contact_emails');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.party_contact_emails');
--> statement-breakpoint

-- Deterministic neutral party numbers per tenant: PTY-LEGACY-<6 digits>, ordered by created_at then id.
CREATE TEMP TABLE party_unified_neutral_code ON COMMIT DROP AS
SELECT "id", "tenant_id",
       'PTY-LEGACY-' || lpad(row_number() OVER (PARTITION BY "tenant_id" ORDER BY "created_at", "id")::text, 6, '0') AS "new_code"
  FROM "app"."parties";
--> statement-breakpoint

-- Backfill roles, contacts, phones, emails, aliases and neutral party codes per tenant. Member tables are
-- tenant-scoped, so each write is audited under that tenant's default entity (bos.organization_id).
DO $$
DECLARE
	v_tenant uuid;
	v_default uuid;
	v_roles bigint := 0;
	v_contacts bigint := 0;
	v_phones bigint := 0;
	v_emails bigint := 0;
	v_aliases bigint := 0;
	v_codes bigint := 0;
	n bigint;
BEGIN
	FOR v_tenant, v_default IN
		SELECT o."tenant_id", o."id" FROM "app"."organizations" o WHERE o."is_default" ORDER BY o."tenant_id"
	LOOP
		PERFORM set_config('bos.organization_id', v_default::text, true);

		INSERT INTO "app"."party_roles" ("tenant_id", "party_id", "role")
		SELECT c."tenant_id", c."id", 'customer' FROM "app"."customers" c WHERE c."tenant_id" = v_tenant
		UNION ALL
		SELECT v."tenant_id", v."id", 'vendor' FROM "app"."vendors" v WHERE v."tenant_id" = v_tenant
		UNION ALL
		SELECT p."tenant_id", p."id", p."kind" FROM "app"."parties" p WHERE p."tenant_id" = v_tenant AND p."kind" IN ('customer', 'vendor')
		ON CONFLICT DO NOTHING;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_roles := v_roles + n;

		INSERT INTO "app"."party_contacts"
			("id", "tenant_id", "party_id", "full_name", "title", "email_norm", "country", "is_primary",
			 "receives_billing", "receives_procurement", "portal_contact", "removed_at", "removed_by",
			 "sort_order", "version", "created_at", "updated_at")
		SELECT c."id", c."tenant_id", c."customer_id", c."full_name", c."title", c."email_norm", c."country",
		       c."is_primary", c."receives_billing", false, false, c."removed_at", c."removed_by",
		       0, c."version", c."created_at", c."updated_at"
		  FROM "app"."customer_contacts" c
		 WHERE c."tenant_id" = v_tenant
		ON CONFLICT DO NOTHING;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_contacts := v_contacts + n;

		INSERT INTO "app"."party_contacts"
			("id", "tenant_id", "party_id", "full_name", "title", "email_norm", "country", "is_primary",
			 "receives_billing", "receives_procurement", "portal_contact", "removed_at", "removed_by",
			 "sort_order", "version", "created_at", "updated_at")
		SELECT c."id", c."tenant_id", c."vendor_id", c."full_name", c."title", c."email_norm", c."country",
		       c."is_primary", false, c."is_primary", false, NULL, NULL,
		       0, c."version", c."created_at", c."updated_at"
		  FROM "app"."vendor_contacts" c
		 WHERE c."tenant_id" = v_tenant
		ON CONFLICT DO NOTHING;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_contacts := v_contacts + n;

		INSERT INTO "app"."party_contact_phones"
			("id", "tenant_id", "contact_id", "country", "e164", "label", "sort_order", "is_primary", "created_at")
		SELECT p."id", p."tenant_id", p."contact_id", p."country", p."e164", p."label", p."sort_order",
		       p."is_primary", p."created_at"
		  FROM "app"."customer_contact_phones" p
		 WHERE p."tenant_id" = v_tenant
		ON CONFLICT DO NOTHING;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_phones := v_phones + n;

		INSERT INTO "app"."party_contact_phones"
			("id", "tenant_id", "contact_id", "country", "e164", "label", "sort_order", "is_primary", "created_at")
		SELECT p."id", p."tenant_id", p."contact_id", p."country", p."e164", p."label", p."sort_order",
		       p."is_primary", p."created_at"
		  FROM "app"."vendor_contact_phones" p
		 WHERE p."tenant_id" = v_tenant
		ON CONFLICT DO NOTHING;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_phones := v_phones + n;

		INSERT INTO "app"."party_contact_emails"
			("tenant_id", "contact_id", "email_norm", "label", "sort_order", "is_primary", "created_at")
		SELECT c."tenant_id", c."id", c."email_norm", NULL, 0, true, c."created_at"
		  FROM "app"."party_contacts" c
		 WHERE c."tenant_id" = v_tenant AND c."email_norm" IS NOT NULL
		ON CONFLICT DO NOTHING;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_emails := v_emails + n;

		INSERT INTO "app"."party_aliases" ("tenant_id", "party_id", "code", "kind")
		SELECT c."tenant_id", c."id", c."number", 'customer_number'
		  FROM "app"."customers" c
		 WHERE c."tenant_id" = v_tenant
		ON CONFLICT ("tenant_id", "code") DO NOTHING;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_aliases := v_aliases + n;

		INSERT INTO "app"."party_aliases" ("tenant_id", "party_id", "code", "kind")
		SELECT p."tenant_id", p."id", p."code",
		       CASE WHEN EXISTS (
		         SELECT 1 FROM "app"."vendors" v
		          WHERE v."tenant_id" = p."tenant_id" AND v."id" = p."id"
		       ) THEN 'vendor_code' ELSE 'legacy' END
		  FROM "app"."parties" p
		  JOIN party_unified_neutral_code n ON n."id" = p."id"
		 WHERE p."tenant_id" = v_tenant AND p."code" IS DISTINCT FROM n."new_code"
		ON CONFLICT ("tenant_id", "code") DO NOTHING;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_aliases := v_aliases + n;

		UPDATE "app"."parties" p
		   SET "code" = n."new_code"
		  FROM party_unified_neutral_code n
		 WHERE p."tenant_id" = v_tenant AND n."id" = p."id" AND p."code" IS DISTINCT FROM n."new_code";
		GET DIAGNOSTICS n = ROW_COUNT;
		v_codes := v_codes + n;

		PERFORM set_config('bos.organization_id', '', true);
	END LOOP;

	RAISE NOTICE 'migration-0981: party_roles=%, party_contacts=%, party_contact_phones=%, party_contact_emails=%, party_aliases=%, neutral_codes=%',
		v_roles, v_contacts, v_phones, v_emails, v_aliases, v_codes;
END
$$;
--> statement-breakpoint

-- Retarget every role-kind foreign key from parties(tenant_id, id, kind) to party_roles(tenant_id, party_id, role).
ALTER TABLE "app"."idp_orgs" DROP CONSTRAINT "idp_orgs_tenant_party_kind_fk";
--> statement-breakpoint
ALTER TABLE "app"."idp_orgs" ADD CONSTRAINT "idp_orgs_tenant_party_kind_fk" FOREIGN KEY ("tenant_id", "party_id", "kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."idp_orgs" DROP CONSTRAINT "idp_orgs_tenant_party_unique";
--> statement-breakpoint
ALTER TABLE "app"."idp_orgs" ADD CONSTRAINT "idp_orgs_tenant_party_kind_unique" UNIQUE("tenant_id", "party_id", "kind");
--> statement-breakpoint
ALTER TABLE "app"."test_memos" DROP CONSTRAINT "test_memos_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."test_memos" ADD CONSTRAINT "test_memos_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP CONSTRAINT "customers_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."customers" ADD CONSTRAINT "customers_party_fk" FOREIGN KEY ("tenant_id", "id", "party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."quotations" DROP CONSTRAINT "quotations_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."quotations" ADD CONSTRAINT "quotations_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."open_items" DROP CONSTRAINT "open_items_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."open_items" ADD CONSTRAINT "open_items_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."open_items" DROP CONSTRAINT "open_items_vendor_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."open_items" ADD CONSTRAINT "open_items_vendor_party_fk" FOREIGN KEY ("tenant_id", "vendor_party_id", "vendor_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."sales_orders" DROP CONSTRAINT "sales_orders_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."sales_orders" ADD CONSTRAINT "sales_orders_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."invoices" DROP CONSTRAINT "invoices_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."invoices" ADD CONSTRAINT "invoices_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."payments" DROP CONSTRAINT "payments_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."payments" ADD CONSTRAINT "payments_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."verification_cases" DROP CONSTRAINT "verification_cases_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."verification_cases" ADD CONSTRAINT "verification_cases_party_fk" FOREIGN KEY ("tenant_id", "party_id", "party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP CONSTRAINT "vendors_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."vendors" ADD CONSTRAINT "vendors_party_fk" FOREIGN KEY ("tenant_id", "id", "party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."vendor_bill_submissions" DROP CONSTRAINT "vendor_bill_submissions_vendor_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."vendor_bill_submissions" ADD CONSTRAINT "vendor_bill_submissions_vendor_party_fk" FOREIGN KEY ("tenant_id", "vendor_party_id", "vendor_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."projects" DROP CONSTRAINT "projects_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."project_handovers" DROP CONSTRAINT "project_handovers_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."project_handovers" ADD CONSTRAINT "project_handovers_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."journal_lines" DROP CONSTRAINT "journal_lines_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."journal_lines" ADD CONSTRAINT "journal_lines_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."journal_lines" DROP CONSTRAINT "journal_lines_vendor_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."journal_lines" ADD CONSTRAINT "journal_lines_vendor_party_fk" FOREIGN KEY ("tenant_id", "vendor_party_id", "vendor_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."manual_journal_lines" DROP CONSTRAINT "manual_journal_lines_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."manual_journal_lines" ADD CONSTRAINT "manual_journal_lines_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."manual_journal_lines" DROP CONSTRAINT "manual_journal_lines_vendor_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."manual_journal_lines" ADD CONSTRAINT "manual_journal_lines_vendor_party_fk" FOREIGN KEY ("tenant_id", "vendor_party_id", "vendor_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."vendor_delivery_notices" DROP CONSTRAINT "vendor_delivery_notices_vendor_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."vendor_delivery_notices" ADD CONSTRAINT "vendor_delivery_notices_vendor_party_fk" FOREIGN KEY ("tenant_id", "vendor_party_id", "vendor_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."stock_serials" DROP CONSTRAINT "stock_serials_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."stock_serials" ADD CONSTRAINT "stock_serials_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."delivery_orders" DROP CONSTRAINT "delivery_orders_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."delivery_orders" ADD CONSTRAINT "delivery_orders_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."stock_returns" DROP CONSTRAINT "stock_returns_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."stock_returns" ADD CONSTRAINT "stock_returns_party_fk" FOREIGN KEY ("tenant_id", "party_id", "party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."contracts" DROP CONSTRAINT "contracts_customer_party_fk";
--> statement-breakpoint
ALTER TABLE "app"."contracts" ADD CONSTRAINT "contracts_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint

-- Retarget contact foreign keys to party_contacts.
ALTER TABLE "app"."leads" DROP CONSTRAINT "leads_contact_fk";
--> statement-breakpoint
ALTER TABLE "app"."leads" ADD CONSTRAINT "leads_contact_fk" FOREIGN KEY ("tenant_id", "customer_id", "contact_id") REFERENCES "app"."party_contacts"("tenant_id", "party_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."opportunities" DROP CONSTRAINT "opportunities_contact_fk";
--> statement-breakpoint
ALTER TABLE "app"."opportunities" ADD CONSTRAINT "opportunities_contact_fk" FOREIGN KEY ("tenant_id", "customer_id", "contact_id") REFERENCES "app"."party_contacts"("tenant_id", "party_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."activities" DROP CONSTRAINT "activities_contact_fk";
--> statement-breakpoint
ALTER TABLE "app"."activities" ADD CONSTRAINT "activities_contact_fk" FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "app"."party_contacts"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" DROP CONSTRAINT "quotation_versions_contact_fk";
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD CONSTRAINT "quotation_versions_contact_fk" FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "app"."party_contacts"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."projects" DROP CONSTRAINT "projects_customer_contact_fk";
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_customer_contact_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_contact_id") REFERENCES "app"."party_contacts"("tenant_id", "party_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."contracts" DROP CONSTRAINT "contracts_contact_fk";
--> statement-breakpoint
ALTER TABLE "app"."contracts" ADD CONSTRAINT "contracts_contact_fk" FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "app"."party_contacts"("tenant_id", "id");
--> statement-breakpoint

-- Drop the redundant document customer FKs; the *_customer_party_fk role FKs remain.
ALTER TABLE "app"."quotations" DROP CONSTRAINT "quotations_customer_fk";
--> statement-breakpoint
ALTER TABLE "app"."sales_orders" DROP CONSTRAINT "sales_orders_customer_fk";
--> statement-breakpoint
ALTER TABLE "app"."invoices" DROP CONSTRAINT "invoices_customer_fk";
--> statement-breakpoint
ALTER TABLE "app"."projects" DROP CONSTRAINT "projects_customer_fk";
--> statement-breakpoint
ALTER TABLE "app"."project_handovers" DROP CONSTRAINT "project_handovers_customer_fk";
--> statement-breakpoint
ALTER TABLE "app"."delivery_orders" DROP CONSTRAINT "delivery_orders_customer_fk";
--> statement-breakpoint
ALTER TABLE "app"."contracts" DROP CONSTRAINT "contracts_customer_fk";
--> statement-breakpoint

-- CRM rows keep customer_id but enforce the customer role through party_roles.
ALTER TABLE "app"."leads" DROP CONSTRAINT "leads_customer_fk";
--> statement-breakpoint
ALTER TABLE "app"."leads" ADD COLUMN "customer_party_kind" text GENERATED ALWAYS AS ('customer') STORED;
--> statement-breakpoint
ALTER TABLE "app"."leads" ADD CONSTRAINT "leads_customer_role_fk" FOREIGN KEY ("tenant_id", "customer_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."opportunities" DROP CONSTRAINT "opportunities_customer_fk";
--> statement-breakpoint
ALTER TABLE "app"."opportunities" ADD COLUMN "customer_party_kind" text GENERATED ALWAYS AS ('customer') STORED;
--> statement-breakpoint
ALTER TABLE "app"."opportunities" ADD CONSTRAINT "opportunities_customer_role_fk" FOREIGN KEY ("tenant_id", "customer_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint
ALTER TABLE "app"."activities" DROP CONSTRAINT "activities_customer_fk";
--> statement-breakpoint
ALTER TABLE "app"."activities" ADD COLUMN "customer_party_kind" text GENERATED ALWAYS AS ('customer') STORED;
--> statement-breakpoint
ALTER TABLE "app"."activities" ADD CONSTRAINT "activities_customer_role_fk" FOREIGN KEY ("tenant_id", "customer_id", "customer_party_kind") REFERENCES "app"."party_roles"("tenant_id", "party_id", "role");
--> statement-breakpoint

-- Backfill the parties organization fields (legal form kind now replaces the old role kind).
DO $$
DECLARE
	v_tenant uuid;
	v_default uuid;
	v_customers bigint := 0;
	v_vendors bigint := 0;
	v_profileless bigint := 0;
	n bigint;
BEGIN
	FOR v_tenant, v_default IN
		SELECT o."tenant_id", o."id" FROM "app"."organizations" o WHERE o."is_default" ORDER BY o."tenant_id"
	LOOP
		PERFORM set_config('bos.organization_id', v_default::text, true);

		UPDATE "app"."parties" p
		   SET "legal_name" = c."legal_name",
		       "pan_vat_no" = upper(btrim(c."pan_vat_no")),
		       "industry" = c."industry",
		       "kind" = CASE WHEN c."country" <> 'NP' THEN 'foreign' ELSE 'company' END,
		       "vat_registered" = false,
		       "address_line" = c."address_line",
		       "address_city" = c."address_city",
		       "country" = c."country",
		       "default_currency" = coalesce(c."default_currency",
		         CASE c."country" WHEN 'NP' THEN 'NPR' WHEN 'IN' THEN 'INR' ELSE 'USD' END)
		  FROM "app"."customers" c
		 WHERE c."tenant_id" = v_tenant AND p."tenant_id" = v_tenant AND p."id" = c."id";
		GET DIAGNOSTICS n = ROW_COUNT;
		v_customers := v_customers + n;

		UPDATE "app"."parties" p
		   SET "legal_name" = v."legal_name",
		       "pan_vat_no" = upper(btrim(v."pan")),
		       "industry" = NULL,
		       "kind" = CASE v."kind"
		         WHEN 'individual' THEN 'proprietor'
		         WHEN 'proprietor' THEN 'proprietor'
		         WHEN 'foreign' THEN 'foreign'
		         ELSE 'company'
		       END,
		       "vat_registered" = v."vat_registered",
		       "address_line" = v."address_line",
		       "address_city" = v."address_city",
		       "country" = v."country",
		       "default_currency" = CASE v."country" WHEN 'NP' THEN 'NPR' WHEN 'IN' THEN 'INR' ELSE 'USD' END
		  FROM "app"."vendors" v
		 WHERE v."tenant_id" = v_tenant AND p."tenant_id" = v_tenant AND p."id" = v."id";
		GET DIAGNOSTICS n = ROW_COUNT;
		v_vendors := v_vendors + n;

		UPDATE "app"."parties" p
		   SET "kind" = 'company'
		 WHERE p."tenant_id" = v_tenant
		   AND p."kind" IN ('customer', 'vendor')
		   AND NOT EXISTS (
		     SELECT 1 FROM "app"."customers" c WHERE c."tenant_id" = p."tenant_id" AND c."id" = p."id"
		   )
		   AND NOT EXISTS (
		     SELECT 1 FROM "app"."vendors" v WHERE v."tenant_id" = p."tenant_id" AND v."id" = p."id"
		   );
		GET DIAGNOSTICS n = ROW_COUNT;
		v_profileless := v_profileless + n;

		PERFORM set_config('bos.organization_id', '', true);
	END LOOP;

	RAISE NOTICE 'migration-0981: parties filled from customers=%, vendors=%, profileless mapped=%',
		v_customers, v_vendors, v_profileless;
END
$$;
--> statement-breakpoint

-- parties organization constraints, keys and search/filter indexes.
ALTER TABLE "app"."parties" ADD CONSTRAINT "parties_kind_check" CHECK ("kind" in ('company', 'proprietor', 'foreign'));
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD CONSTRAINT "parties_foreign_country_check" CHECK (("kind" = 'foreign') = ("country" <> 'NP'));
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD CONSTRAINT "parties_pan_vat_no_check" CHECK ("pan_vat_no" IS NULL OR "pan_vat_no" ~ '^[A-Z0-9-]{5,20}$');
--> statement-breakpoint
-- Legacy pre-P7 customer rows may carry a non-9-digit Nepal PAN; contracts and action gates enforce the strict rule.
ALTER TABLE "app"."parties" ADD CONSTRAINT "parties_domestic_pan_vat_no_check" CHECK ("country" <> 'NP' OR "pan_vat_no" IS NULL OR "pan_vat_no" ~ '^[0-9]{9}$') NOT VALID;
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD CONSTRAINT "parties_address_check" CHECK ((("address_line" IS NULL) = ("address_city" IS NULL)) AND ("address_line" IS NULL OR (btrim("address_line") <> '' AND btrim("address_city") <> '')));
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD CONSTRAINT "parties_country_check" CHECK ("country" ~ '^[A-Z]{2}$');
--> statement-breakpoint
ALTER TABLE "app"."parties" ADD CONSTRAINT "parties_default_currency_check" CHECK ("default_currency" in ('NPR', 'INR', 'USD'));
--> statement-breakpoint
CREATE UNIQUE INDEX "parties_tenant_pan_vat_no_unique" ON "app"."parties" USING btree ("tenant_id", "pan_vat_no") WHERE "pan_vat_no" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "parties_pan_vat_no_trgm_idx" ON "app"."parties" USING gin ("pan_vat_no" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "parties_tenant_kind_idx" ON "app"."parties" USING btree ("tenant_id", "kind");
--> statement-breakpoint
CREATE INDEX "parties_tenant_country_idx" ON "app"."parties" USING btree ("tenant_id", "country");
--> statement-breakpoint
ALTER TABLE "app"."parties" DROP CONSTRAINT IF EXISTS "parties_tenant_id_kind_unique";
--> statement-breakpoint

ALTER TABLE "app"."party_import_batches" DROP CONSTRAINT "party_import_batches_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."party_import_batches" ADD CONSTRAINT "party_import_batches_kind_check" CHECK ("kind" in ('customer', 'vendor', 'partner', 'party'));
--> statement-breakpoint
RESET lock_timeout;
