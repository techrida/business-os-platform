-- 0861_quotation_route_extra_triggers (unit C09, US-126, CD4 default c): non-standard terms send a quotation to
-- Management.
--
-- For every entity whose CURRENT quotation_version route is still the seeded v1 (spec equal to `v_old` word for word),
-- this publishes `v_new` as the next version, retires the old one and points the definition at it. An entity whose
-- admin changed the route keeps it (counted in the NOTICE). The margin-floor and discount-amount rules are not added:
-- the Founder adds them with a number in Settings > Workflows (CH-15). Open requests keep their frozen
-- workflow_version_id. Running it again does nothing.
--
-- Runs as bos_owner in the migrator's transaction. The version and definition audit rows are recorded as
-- system:migration-0861.

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0861', true),
	set_config('bos.correlation_id', 'migration-0861:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint

DO $$
DECLARE
	v_old jsonb := '{"documentType": "quotation_version", "steps": [{"id": "accountant", "kind": "role", "role": "accountant", "reason": "Base route: accountant checks the quotation"}, {"id": "finance", "kind": "role", "role": "finance", "reason": "Base route: finance approves"}], "rules": [{"id": "management", "when": {"any": [{"field": "amountNpr", "op": "gt", "value": "100000"}, {"field": "discountApprovalRequired", "op": "eq", "value": true}]}, "add": {"id": "management", "kind": "role", "role": "management", "reason": "Management approval: above 1,00,000 NPR or a discount above 12% ({effectiveDiscountPct}%)"}, "position": "end", "reason": "Amount over NPR 1,00,000 or discount above 12%"}, {"id": "over-10-lakh", "when": {"field": "amountNpr", "op": "gt", "value": "1000000"}, "add": {"id": "founder", "kind": "role", "role": "founder", "reason": "Founder approval because the NPR amount exceeds 10,00,000"}, "position": "end", "reason": "Amount over NPR 10,00,000"}], "distinctApprovers": true, "sla": {"remindAfterHours": 24, "escalateAfterHours": 72, "escalateTo": {"role": "founder"}}}'::jsonb;
	v_new jsonb := '{"documentType": "quotation_version", "steps": [{"id": "accountant", "kind": "role", "role": "accountant", "reason": "Base route: accountant checks the quotation"}, {"id": "finance", "kind": "role", "role": "finance", "reason": "Base route: finance approves"}], "rules": [{"id": "management", "when": {"any": [{"field": "amountNpr", "op": "gt", "value": "100000"}, {"field": "discountApprovalRequired", "op": "eq", "value": true}, {"field": "nonStandardTerms", "op": "eq", "value": true}]}, "add": {"id": "management", "kind": "role", "role": "management", "reason": "Management approval: above 1,00,000 NPR, a discount above 12% ({effectiveDiscountPct}%) or non-standard terms"}, "position": "end", "reason": "Amount over NPR 1,00,000, discount above 12% or terms are non-standard"}, {"id": "over-10-lakh", "when": {"field": "amountNpr", "op": "gt", "value": "1000000"}, "add": {"id": "founder", "kind": "role", "role": "founder", "reason": "Founder approval because the NPR amount exceeds 10,00,000"}, "position": "end", "reason": "Amount over NPR 10,00,000"}], "distinctApprovers": true, "sla": {"remindAfterHours": 24, "escalateAfterHours": 72, "escalateTo": {"role": "founder"}}}'::jsonb;
	r record;
	v_version_id uuid;
	v_moved bigint := 0;
	v_kept bigint := 0;
BEGIN
	FOR r IN
		SELECT d."id" AS definition_id, d."tenant_id", d."organization_id", v."id" AS current_id, v."spec"
		FROM "app"."workflow_definitions" d
		JOIN "app"."workflow_versions" v ON v."id" = d."current_version_id"
		WHERE d."key" = 'quotation_version' AND v."status" = 'published'
		ORDER BY d."tenant_id", d."organization_id"
		FOR UPDATE OF d
	LOOP
		IF r."spec" <> v_old THEN
			v_kept := v_kept + 1;
			CONTINUE;
		END IF;
		UPDATE "app"."workflow_versions" SET "status" = 'retired' WHERE "id" = r.current_id;
		INSERT INTO "app"."workflow_versions"
			("tenant_id", "organization_id", "definition_id", "version", "status", "spec", "published_at", "published_by")
		SELECT r."tenant_id", r."organization_id", r.definition_id, max(w."version") + 1, 'published', v_new, now(), NULL
		FROM "app"."workflow_versions" w
		WHERE w."definition_id" = r.definition_id
		RETURNING "id" INTO v_version_id;
		UPDATE "app"."workflow_definitions" SET "current_version_id" = v_version_id WHERE "id" = r.definition_id;
		v_moved := v_moved + 1;
	END LOOP;
	RAISE NOTICE '0861: % quotation_version workflow(s) moved to the non-standard-terms route; % with an edited route kept', v_moved, v_kept;
END
$$;
