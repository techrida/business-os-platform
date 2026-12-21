-- 0982_party_unified_cleanup: contract cleanup after 0981. Replaces contract_versions_guard to read parties,
-- drops the old split contact/phone tables, and slims customers and vendors to 1:1 role profiles.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0982', true),
	set_config('bos.correlation_id', 'migration-0982:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

-- C14/C15: the version snapshot reads the party legal name from app.parties; all freeze logic is unchanged.
CREATE OR REPLACE FUNCTION "app"."contract_versions_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."status" <> 'draft' THEN
			RAISE EXCEPTION 'contract version % must be created as draft, not %', NEW."id", NEW."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_versions_insert_draft_check';
		END IF;
		RETURN NEW;
	END IF;
	IF TG_OP = 'DELETE' THEN
		IF OLD."status" NOT IN ('draft', 'returned') THEN
			RAISE EXCEPTION 'contract version % is % and cannot be deleted', OLD."id", OLD."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_versions_frozen_check';
		END IF;
		RETURN OLD;
	END IF;
	IF OLD."status" IN ('draft', 'returned') THEN
		IF NEW."status" IN ('pending_approval', 'approved') THEN
			SELECT c."title", party."legal_name", issuer."legal_name"
				INTO STRICT NEW."submitted_title", NEW."submitted_customer_name", NEW."submitted_issuer_name"
				FROM "app"."contracts" c
				JOIN "app"."parties" party
					ON party."tenant_id" = c."tenant_id" AND party."id" = c."customer_party_id"
				JOIN "app"."organizations" issuer
					ON issuer."tenant_id" = c."tenant_id" AND issuer."id" = c."organization_id"
				WHERE c."tenant_id" = NEW."tenant_id"
					AND c."organization_id" = NEW."organization_id" AND c."id" = NEW."contract_id";
		END IF;
		RETURN NEW;
	END IF;
	-- A decided version never becomes editable again, directly or through a fresh approval: only a version in
	-- approval may be returned, and only an editable one (handled above) may enter approval.
	IF NEW."status" IS DISTINCT FROM OLD."status" AND (
		NEW."status" IN ('draft', 'pending_approval')
		OR (NEW."status" = 'returned' AND OLD."status" <> 'pending_approval')
	) THEN
		RAISE EXCEPTION 'contract version % is % and cannot become % again', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_versions_frozen_check';
	END IF;
	IF OLD."contract_id" IS DISTINCT FROM NEW."contract_id"
		OR OLD."version_no" IS DISTINCT FROM NEW."version_no"
		OR OLD."quotation_version_id" IS DISTINCT FROM NEW."quotation_version_id"
		OR OLD."template_id" IS DISTINCT FROM NEW."template_id"
		OR OLD."template_snapshot" IS DISTINCT FROM NEW."template_snapshot"
		OR OLD."clauses" IS DISTINCT FROM NEW."clauses"
		OR OLD."merged_values" IS DISTINCT FROM NEW."merged_values"
		OR OLD."clauses_edited" IS DISTINCT FROM NEW."clauses_edited"
		OR OLD."merged_values_edited" IS DISTINCT FROM NEW."merged_values_edited"
		OR OLD."submitted_title" IS DISTINCT FROM NEW."submitted_title"
		OR OLD."submitted_customer_name" IS DISTINCT FROM NEW."submitted_customer_name"
		OR OLD."submitted_issuer_name" IS DISTINCT FROM NEW."submitted_issuer_name"
		OR OLD."change_reason" IS DISTINCT FROM NEW."change_reason"
		OR OLD."currency" IS DISTINCT FROM NEW."currency"
		OR OLD."amount" IS DISTINCT FROM NEW."amount"
		OR OLD."amount_npr" IS DISTINCT FROM NEW."amount_npr"
		OR OLD."content_sha256" IS DISTINCT FROM NEW."content_sha256" THEN
		RAISE EXCEPTION 'contract version %: the content is frozen once the version leaves draft', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_versions_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint

-- The split contact and phone tables are now copied into party_contacts / party_contact_phones / party_contact_emails.
DROP TABLE "app"."customer_contact_phones";
--> statement-breakpoint
DROP TABLE "app"."vendor_contact_phones";
--> statement-breakpoint
DROP TABLE "app"."customer_contacts";
--> statement-breakpoint
DROP TABLE "app"."vendor_contacts";
--> statement-breakpoint

-- Slim customers to its role profile (shared columns moved to parties).
DROP INDEX "app"."customers_tenant_pan_vat_no_unique";
--> statement-breakpoint
DROP INDEX "app"."customers_tenant_name_norm_idx";
--> statement-breakpoint
DROP INDEX "app"."customers_legal_name_trgm_idx";
--> statement-breakpoint
DROP INDEX "app"."customers_name_norm_trgm_idx";
--> statement-breakpoint
DROP INDEX "app"."customers_number_trgm_idx";
--> statement-breakpoint
DROP INDEX "app"."customers_pan_vat_no_trgm_idx";
--> statement-breakpoint
DROP INDEX "app"."customers_tenant_industry_idx";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP CONSTRAINT "customers_tenant_number_unique";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP CONSTRAINT "customers_default_currency_check";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP CONSTRAINT "customers_pan_vat_no_check";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP CONSTRAINT "customers_country_check";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP CONSTRAINT "customers_address_line_check";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP CONSTRAINT "customers_address_city_check";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP COLUMN "number";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP COLUMN "legal_name";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP COLUMN "name_norm";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP COLUMN "pan_vat_no";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP COLUMN "industry";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP COLUMN "default_currency";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP COLUMN "country";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP COLUMN "address_line";
--> statement-breakpoint
ALTER TABLE "app"."customers" DROP COLUMN "address_city";
--> statement-breakpoint

-- Slim vendors to its role profile (shared columns moved to parties).
DROP INDEX "app"."vendors_tenant_pan_unique";
--> statement-breakpoint
DROP INDEX "app"."vendors_legal_name_trgm_idx";
--> statement-breakpoint
DROP INDEX "app"."vendors_pan_trgm_idx";
--> statement-breakpoint
DROP INDEX "app"."vendors_tenant_kind_idx";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP CONSTRAINT "vendors_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP CONSTRAINT "vendors_country_check";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP CONSTRAINT "vendors_foreign_country_check";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP CONSTRAINT "vendors_pan_check";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP CONSTRAINT "vendors_pan_format_check";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP CONSTRAINT "vendors_address_check";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP COLUMN "legal_name";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP COLUMN "kind";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP COLUMN "pan";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP COLUMN "vat_registered";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP COLUMN "country";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP COLUMN "address_line";
--> statement-breakpoint
ALTER TABLE "app"."vendors" DROP COLUMN "address_city";
--> statement-breakpoint

-- Name/legal_name search index follows the renamed column.
DROP INDEX "app"."parties_name_trgm_idx";
--> statement-breakpoint
CREATE INDEX "parties_legal_name_trgm_idx" ON "app"."parties" USING gin ("legal_name" gin_trgm_ops);
--> statement-breakpoint
ALTER TABLE "app"."parties" DROP CONSTRAINT IF EXISTS "parties_tenant_id_kind_unique";
--> statement-breakpoint
RESET lock_timeout;
