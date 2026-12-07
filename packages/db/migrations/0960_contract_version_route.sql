-- 0960_contract_version_route (P7 unit C15): v1 of the contract_version approval workflow. Management approves
-- every contract that needs approval; the Founder too when the contract value is known and above NPR 10,00,000.
-- ContractSubmitService (C14) opens a request only when the clauses were edited or no accepted quotation stands
-- behind the contract. Facts: amountNpr (null for NDA, SLA and partnership), amountKnown (guard: the engine throws on
-- a missing fact), clausesEdited, contractType, hasApprovedQuotation.
--
-- Seeded per entity (ADR 0027), only for an entity that already has workflows; an entity that already has the
-- workflow is left alone, so running it again changes nothing. A new entity gets it from tools/seed-zitadel
-- (CONTRACT_VERSION_WORKFLOW_SPEC in src/workflow-specs.ts); db-seed.test.ts keeps that copy equal to v_spec.
-- Runs as bos_owner in the migrator's transaction; the rows are recorded as system:migration-0960.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0960', true),
	set_config('bos.correlation_id', 'migration-0960:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true),
	set_config('lock_timeout', '5s', true);
--> statement-breakpoint
DO $$
DECLARE
	v_spec jsonb := '{"documentType": "contract_version", "steps": [{"id": "management", "kind": "role", "role": "management", "reason": "Base route: Management approves the contract"}], "rules": [{"id": "over-10-lakh", "when": {"all": [{"field": "amountKnown", "op": "eq", "value": true}, {"field": "amountNpr", "op": "gt", "value": "1000000"}]}, "add": {"id": "founder", "kind": "role", "role": "founder", "reason": "Founder approval because the contract value exceeds NPR 10,00,000"}, "position": "end", "reason": "Contract value over NPR 10,00,000"}], "distinctApprovers": true, "sla": {"remindAfterHours": 24, "escalateAfterHours": 72, "escalateTo": {"role": "founder"}}}'::jsonb;
	target record;
	v_definition_id uuid;
	v_version_id uuid;
	v_added bigint := 0;
BEGIN
	FOR target IN
		SELECT DISTINCT wd."tenant_id", wd."organization_id"
		FROM "app"."workflow_definitions" wd
		WHERE NOT EXISTS (
			SELECT 1 FROM "app"."workflow_definitions" c
			WHERE c."tenant_id" = wd."tenant_id"
				AND c."organization_id" = wd."organization_id"
				AND (c."document_type" = 'contract_version' OR c."key" = 'contract_version')
		)
		ORDER BY wd."tenant_id", wd."organization_id"
	LOOP
		PERFORM set_config('bos.tenant_id', target."tenant_id"::text, true);
		PERFORM set_config('bos.organization_id', target."organization_id"::text, true);

		INSERT INTO "app"."workflow_definitions" ("tenant_id", "organization_id", "key", "name", "document_type")
		VALUES (target."tenant_id", target."organization_id", 'contract_version', 'Contract approval', 'contract_version')
		RETURNING "id" INTO v_definition_id;

		INSERT INTO "app"."workflow_versions"
			("tenant_id", "organization_id", "definition_id", "version", "status", "spec", "published_at", "published_by")
		VALUES (target."tenant_id", target."organization_id", v_definition_id, 1, 'published', v_spec, now(), NULL)
		RETURNING "id" INTO v_version_id;

		UPDATE "app"."workflow_definitions" SET "current_version_id" = v_version_id WHERE "id" = v_definition_id;
		v_added := v_added + 1;
	END LOOP;
	RAISE NOTICE '0960: contract_version workflow added for % entities', v_added;
END
$$;
--> statement-breakpoint
-- C14 hand-off: keep exactly the title and party labels that existed when this version was submitted.
ALTER TABLE "app"."contract_versions" ADD COLUMN IF NOT EXISTS "submitted_title" text;
--> statement-breakpoint
ALTER TABLE "app"."contract_versions" ADD COLUMN IF NOT EXISTS "submitted_customer_name" text;
--> statement-breakpoint
ALTER TABLE "app"."contract_versions" ADD COLUMN IF NOT EXISTS "submitted_issuer_name" text;
--> statement-breakpoint
ALTER TABLE "app"."contract_versions" ADD COLUMN IF NOT EXISTS "merged_values_edited" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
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
			SELECT c."title", customer."legal_name", issuer."legal_name"
				INTO STRICT NEW."submitted_title", NEW."submitted_customer_name", NEW."submitted_issuer_name"
				FROM "app"."contracts" c
				JOIN "app"."customers" customer
					ON customer."tenant_id" = c."tenant_id" AND customer."id" = c."customer_party_id"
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
