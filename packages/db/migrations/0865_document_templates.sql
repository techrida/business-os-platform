-- 0865_document_templates: the template library (US-121, decision card CD3 option b; unit C11). A template is a
-- named set of text blocks with merge fields on one of the five coded layouts, for quotations or contracts.
--   * Entity-owned (tenant_id + organization_id), composite FKs, audited, tenant RLS.
--   * status: draft -> published -> retired. A published or retired row is frozen except its status, default flag,
--     retire time and wording confirmation (document_templates_guard); only a draft can be deleted.
--   * At most one default quotation template per entity, and one default contract template per entity and contract
--     type (two partial unique indexes). A default is always published.
--   * quotation_versions.template_snapshot: the template the render job captures at the first render, like
--     document_style (0046). NULL until then; set only after approval and never changed after
--     (quotation_versions_template_snapshot_guard).
--   * The FK on quotation_versions.template_id is added NOT VALID and validated only when no version names a template:
--     the app never wrote the column, but the API accepted any UUID in it.
-- No data: 0866 adds each entity's default quotation template.
--
-- Runs as bos_owner, split at the breakpoint comments. No GRANT: 0008's default privileges cover new tables.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."document_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"contract_type" text,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"layout" text NOT NULL,
	"blocks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"signature_block" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"copied_from_id" uuid,
	"published_at" timestamp with time zone,
	"published_by" uuid,
	"retired_at" timestamp with time zone,
	"wording_confirmed_at" timestamp with time zone,
	"wording_confirmed_by" uuid,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_templates_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "document_templates_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "document_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "document_templates_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "document_templates_copied_from_fk" FOREIGN KEY ("tenant_id", "organization_id", "copied_from_id") REFERENCES "app"."document_templates"("tenant_id", "organization_id", "id"),
	CONSTRAINT "document_templates_published_by_fk" FOREIGN KEY ("tenant_id", "published_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "document_templates_wording_confirmed_by_fk" FOREIGN KEY ("tenant_id", "wording_confirmed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "document_templates_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "document_templates_document_type_check" CHECK ("document_type" IN ('quotation', 'contract')),
	CONSTRAINT "document_templates_contract_type_check" CHECK (("document_type" = 'contract') = ("contract_type" IS NOT NULL)),
	CONSTRAINT "document_templates_contract_type_value_check" CHECK ("contract_type" IS NULL OR "contract_type" IN ('fixed_price', 'time_material', 'retainer_amc', 'subscription', 'hardware_sale', 'nda', 'sla', 'partnership')),
	CONSTRAINT "document_templates_name_check" CHECK (btrim("name") <> '' AND length("name") <= 120),
	CONSTRAINT "document_templates_status_check" CHECK ("status" IN ('draft', 'published', 'retired')),
	CONSTRAINT "document_templates_layout_check" CHECK ("layout" IN ('banded', 'duo-cards', 'ledger', 'side-labels', 'tinted')),
	CONSTRAINT "document_templates_published_check" CHECK (("status" <> 'draft') = ("published_at" IS NOT NULL)),
	CONSTRAINT "document_templates_retired_check" CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "document_templates_default_check" CHECK (NOT "is_default" OR "status" = 'published'),
	CONSTRAINT "document_templates_wording_confirmed_check" CHECK (("wording_confirmed_at" IS NULL) = ("wording_confirmed_by" IS NULL)),
	CONSTRAINT "document_templates_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "document_templates_one_default_quotation_idx" ON "app"."document_templates" USING btree ("tenant_id", "organization_id") WHERE "is_default" AND "document_type" = 'quotation';
--> statement-breakpoint
CREATE UNIQUE INDEX "document_templates_one_default_contract_idx" ON "app"."document_templates" USING btree ("tenant_id", "organization_id", "contract_type") WHERE "is_default" AND "document_type" = 'contract';
--> statement-breakpoint
CREATE INDEX "document_templates_tenant_org_type_status_idx" ON "app"."document_templates" USING btree ("tenant_id", "organization_id", "document_type", "status");
--> statement-breakpoint
CREATE FUNCTION "app"."document_templates_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF OLD."status" = 'draft' THEN
		IF TG_OP = 'DELETE' THEN
			RETURN OLD;
		END IF;
		RETURN NEW;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'document template %: only a draft can be deleted', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'document_templates_frozen_check';
	END IF;
	IF NEW."status" = 'draft'
		OR (OLD."status" = 'retired' AND NEW."status" <> 'retired')
		OR NEW."id" IS DISTINCT FROM OLD."id"
		OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
		OR NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
		OR NEW."document_type" IS DISTINCT FROM OLD."document_type"
		OR NEW."contract_type" IS DISTINCT FROM OLD."contract_type"
		OR NEW."name" IS DISTINCT FROM OLD."name"
		OR NEW."layout" IS DISTINCT FROM OLD."layout"
		OR NEW."blocks" IS DISTINCT FROM OLD."blocks"
		OR NEW."signature_block" IS DISTINCT FROM OLD."signature_block"
		OR NEW."copied_from_id" IS DISTINCT FROM OLD."copied_from_id"
		OR NEW."published_at" IS DISTINCT FROM OLD."published_at"
		OR NEW."published_by" IS DISTINCT FROM OLD."published_by"
		OR NEW."created_by" IS DISTINCT FROM OLD."created_by"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
		RAISE EXCEPTION 'document template %: a published template does not change', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'document_templates_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."document_templates_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "document_templates_guard" BEFORE UPDATE OR DELETE ON "app"."document_templates"
FOR EACH ROW EXECUTE FUNCTION "app"."document_templates_guard"();
--> statement-breakpoint
SELECT audit.attach('app.document_templates');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.document_templates');
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD COLUMN "template_snapshot" jsonb;
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD CONSTRAINT "quotation_versions_template_snapshot_check" CHECK ("template_snapshot" IS NULL OR jsonb_typeof("template_snapshot") = 'object');
--> statement-breakpoint
CREATE FUNCTION "app"."quotation_versions_template_snapshot_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."template_snapshot" IS NOT NULL THEN
			RAISE EXCEPTION 'quotation version %: the template is captured at render, not at creation', NEW."id"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'quotation_versions_template_snapshot_frozen_check';
		END IF;
		RETURN NEW;
	END IF;
	IF OLD."template_snapshot" IS NOT NULL THEN
		IF NEW."template_snapshot" IS DISTINCT FROM OLD."template_snapshot" THEN
			RAISE EXCEPTION 'quotation version %: the template is frozen once captured', OLD."id"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'quotation_versions_template_snapshot_frozen_check';
		END IF;
	ELSIF NEW."template_snapshot" IS NOT NULL AND OLD."status" IN ('draft', 'returned') THEN
		RAISE EXCEPTION 'quotation version %: the template is captured only after approval', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'quotation_versions_template_snapshot_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."quotation_versions_template_snapshot_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "quotation_versions_template_snapshot_guard" BEFORE INSERT OR UPDATE ON "app"."quotation_versions"
FOR EACH ROW EXECUTE FUNCTION "app"."quotation_versions_template_snapshot_guard"();
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD CONSTRAINT "quotation_versions_template_fk" FOREIGN KEY ("tenant_id", "organization_id", "template_id") REFERENCES "app"."document_templates"("tenant_id", "organization_id", "id") NOT VALID;
--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM "app"."quotation_versions" WHERE "template_id" IS NOT NULL) THEN
		ALTER TABLE "app"."quotation_versions" VALIDATE CONSTRAINT "quotation_versions_template_fk";
	END IF;
END;
$$;
