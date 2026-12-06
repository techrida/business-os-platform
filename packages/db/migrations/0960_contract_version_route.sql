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
