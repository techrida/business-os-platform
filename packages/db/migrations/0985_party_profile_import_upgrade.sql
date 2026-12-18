-- 0985_party_profile_import_upgrade: optional customer address, optional draft vendor PAN/VAT, company website and
-- multiple emails per contact (business-card party/import upgrade).
--
--   * customers.address_line / address_city become nullable and are held together by customers_address_check, as
--     vendors already do. country stays NOT NULL DEFAULT 'NP'.
--   * vendors.pan stays NULL only while the vendor is a draft; a domestic vendor needs nine digits whenever it has
--     a PAN/VAT number, and one once its status leaves draft. A foreign vendor keeps its loose tax id. The import's
--     pan_vat_no column is the shared PAN/VAT number for every party type, not a vendor-only field.
--   * customers.website and vendors.website are nullable text.
--   * customer_contact_emails and vendor_contact_emails mirror the contact phone tables: one row per email, at most
--     one primary, unique per contact. The contact's existing email_norm is copied in as its primary email; the
--     scalar email_norm columns stay in place and are kept synced to the primary email by the API.
--
-- Data written (audited as system:migration-0985): one primary email row for every customer/vendor contact that
-- already has an email_norm. Idempotent: a contact that already has that email or a primary email row is skipped.
-- The short lock_timeout gives up rather than queue behind a long transaction.

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0985', true),
	set_config('bos.correlation_id', 'migration-0985:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."customers" ADD COLUMN "website" text;
--> statement-breakpoint
ALTER TABLE "app"."vendors" ADD COLUMN "website" text;
--> statement-breakpoint
ALTER TABLE "app"."customers" ALTER COLUMN "address_line" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."customers" ALTER COLUMN "address_city" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP CONSTRAINT "customers_address_line_check";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP CONSTRAINT "customers_address_city_check";
--> statement-breakpoint
ALTER TABLE "app"."customers" ADD CONSTRAINT "customers_address_check" CHECK (("address_line" IS NULL) = ("address_city" IS NULL) AND btrim("address_line") <> '' AND btrim("address_city") <> '');
--> statement-breakpoint
ALTER TABLE "app"."party_import_batches" DROP CONSTRAINT "party_import_batches_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."party_import_batches" ADD CONSTRAINT "party_import_batches_kind_check" CHECK ("kind" in ('customer', 'vendor', 'party'));
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP CONSTRAINT "vendors_pan_check";
--> statement-breakpoint
ALTER TABLE "app"."vendors" ADD CONSTRAINT "vendors_pan_check" CHECK ("kind" = 'foreign' OR (("pan" IS NULL OR "pan" ~ '^[0-9]{9}$') AND ("status" = 'draft' OR "pan" IS NOT NULL)));
--> statement-breakpoint
CREATE TABLE "app"."customer_contact_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"email_norm" text NOT NULL,
	"label" text,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_contact_emails_owner_email_unique" UNIQUE("tenant_id", "contact_id", "email_norm"),
	CONSTRAINT "customer_contact_emails_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "customer_contact_emails_contact_fk" FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "app"."customer_contacts"("tenant_id", "id") ON DELETE CASCADE,
	CONSTRAINT "customer_contact_emails_email_norm_check" CHECK ("email_norm" = lower(btrim("email_norm"))),
	CONSTRAINT "customer_contact_emails_label_check" CHECK ("label" in ('work', 'personal', 'billing', 'other')),
	CONSTRAINT "customer_contact_emails_sort_order_check" CHECK ("sort_order" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "customer_contact_emails_owner_primary_unique" ON "app"."customer_contact_emails" USING btree ("tenant_id", "contact_id") WHERE "is_primary";
--> statement-breakpoint
CREATE INDEX "customer_contact_emails_tenant_email_norm_idx" ON "app"."customer_contact_emails" USING btree ("tenant_id", "email_norm");
--> statement-breakpoint
SELECT audit.attach('app.customer_contact_emails');
--> statement-breakpoint
CREATE TABLE "app"."vendor_contact_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"email_norm" text NOT NULL,
	"label" text,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_contact_emails_owner_email_unique" UNIQUE("tenant_id", "contact_id", "email_norm"),
	CONSTRAINT "vendor_contact_emails_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "vendor_contact_emails_contact_fk" FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "app"."vendor_contacts"("tenant_id", "id") ON DELETE CASCADE,
	CONSTRAINT "vendor_contact_emails_email_norm_check" CHECK ("email_norm" = lower(btrim("email_norm"))),
	CONSTRAINT "vendor_contact_emails_label_check" CHECK ("label" in ('work', 'personal', 'billing', 'other')),
	CONSTRAINT "vendor_contact_emails_sort_order_check" CHECK ("sort_order" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_contact_emails_owner_primary_unique" ON "app"."vendor_contact_emails" USING btree ("tenant_id", "contact_id") WHERE "is_primary";
--> statement-breakpoint
CREATE INDEX "vendor_contact_emails_tenant_email_norm_idx" ON "app"."vendor_contact_emails" USING btree ("tenant_id", "email_norm");
--> statement-breakpoint
SELECT audit.attach('app.vendor_contact_emails');
--> statement-breakpoint
DO $$
DECLARE
	v_tenant uuid;
	v_default uuid;
	v_customer bigint := 0;
	v_vendor bigint := 0;
	n bigint;
BEGIN
	FOR v_tenant, v_default IN
		SELECT o."tenant_id", o."id" FROM "app"."organizations" o WHERE o."is_default" ORDER BY o."tenant_id"
	LOOP
		PERFORM set_config('bos.organization_id', v_default::text, true);

		INSERT INTO "app"."customer_contact_emails" ("tenant_id", "contact_id", "email_norm", "label", "sort_order", "is_primary", "created_at")
		SELECT c."tenant_id", c."id", c."email_norm", NULL, 0, true, c."created_at"
		  FROM "app"."customer_contacts" c
		 WHERE c."tenant_id" = v_tenant
		   AND c."email_norm" IS NOT NULL
		   AND NOT EXISTS (
		       SELECT 1 FROM "app"."customer_contact_emails" e
		        WHERE e."tenant_id" = c."tenant_id" AND e."contact_id" = c."id"
		          AND (e."email_norm" = c."email_norm" OR e."is_primary")
		   )
		 ORDER BY c."id";
		GET DIAGNOSTICS n = ROW_COUNT;
		v_customer := v_customer + n;

		INSERT INTO "app"."vendor_contact_emails" ("tenant_id", "contact_id", "email_norm", "label", "sort_order", "is_primary", "created_at")
		SELECT c."tenant_id", c."id", c."email_norm", NULL, 0, true, c."created_at"
		  FROM "app"."vendor_contacts" c
		 WHERE c."tenant_id" = v_tenant
		   AND c."email_norm" IS NOT NULL
		   AND NOT EXISTS (
		       SELECT 1 FROM "app"."vendor_contact_emails" e
		        WHERE e."tenant_id" = c."tenant_id" AND e."contact_id" = c."id"
		          AND (e."email_norm" = c."email_norm" OR e."is_primary")
		   )
		 ORDER BY c."id";
		GET DIAGNOSTICS n = ROW_COUNT;
		v_vendor := v_vendor + n;

		PERFORM set_config('bos.organization_id', '', true);
	END LOOP;

	RAISE NOTICE 'migration-0985: email rows written customer_contact=%, vendor_contact=%', v_customer, v_vendor;
END
$$;
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.customer_contact_emails');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.vendor_contact_emails');
--> statement-breakpoint
RESET lock_timeout;
