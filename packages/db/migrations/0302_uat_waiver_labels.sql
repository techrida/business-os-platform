-- 0302_uat_waiver_labels: the UAT waiver route explains the Founder step with the project value (follow-up audit#7).
--
-- The uat_waiver route (D-P5-12) adds the Founder above NPR 1,000,000 of project contract value, with the billing it
-- unblocks only as the fallback when the project has no contract value. Its two rule labels said "billing it
-- unblocks" and "Billing unblocked"; they now say "project value". Only the two Founder-rule reasons change.
--
-- For every entity whose CURRENT uat_waiver version is still the seeded route (its spec equal to `v_old`, word for
-- word as migration 0224 and tools/seed-zitadel wrote it), this publishes `v_new` as the next version, retires the
-- old one and points the definition at the new one, as ApprovalsAdminService.publish does. An entity whose admin
-- changed the route keeps it (counted in the NOTICE, never overwritten). The seed creates new entities with `v_new`
-- as v1 (UAT_WAIVER_WORKFLOW_SPEC, kept word for word with `v_new` by a test in tools/seed-zitadel).
--
-- In-flight requests are unaffected: every approval request keeps its own workflow_version_id. Running it again
-- finds nothing to do: the current version no longer equals `v_old`.
--
-- Runs as bos_owner in the migrator's transaction. The version and definition audit rows are recorded as
-- system:migration-0302.

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0302', true),
	set_config('bos.correlation_id', 'migration-0302:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint

DO $$
DECLARE
	v_old jsonb := '{"documentType": "uat_waiver", "steps": [{"id": "management", "kind": "role", "role": "management", "reason": "Base route: Management decides whether open critical findings may be waived"}], "rules": [{"id": "founder", "when": {"all": [{"field": "amountNpr", "op": "gt", "value": "1000000.00"}, {"field": "requesterIsFounder", "op": "eq", "value": false}]}, "add": {"id": "founder", "kind": "role", "role": "founder", "reason": "Founder approval because the billing it unblocks exceeds NPR 1,000,000.00"}, "position": "end", "reason": "Billing unblocked of NPR {amountNpr} is above NPR 1,000,000.00"}, {"id": "management_second", "when": {"all": [{"field": "amountNpr", "op": "gt", "value": "1000000.00"}, {"field": "requesterIsFounder", "op": "eq", "value": true}]}, "add": {"id": "management_second", "kind": "role", "role": "management", "reason": "A second Management approval replaces the Founder, who asked for this waiver (AD8)"}, "position": "end", "reason": "The Founder asked for this waiver, of NPR {amountNpr}, above NPR 1,000,000.00"}], "distinctApprovers": true, "sla": {"remindAfterHours": 24, "escalateAfterHours": 72, "escalateTo": {"role": "founder"}}}'::jsonb;
	v_new jsonb := '{"documentType": "uat_waiver", "steps": [{"id": "management", "kind": "role", "role": "management", "reason": "Base route: Management decides whether open critical findings may be waived"}], "rules": [{"id": "founder", "when": {"all": [{"field": "amountNpr", "op": "gt", "value": "1000000.00"}, {"field": "requesterIsFounder", "op": "eq", "value": false}]}, "add": {"id": "founder", "kind": "role", "role": "founder", "reason": "Founder approval because the project value exceeds NPR 1,000,000.00"}, "position": "end", "reason": "Project value of NPR {amountNpr} is above NPR 1,000,000.00"}, {"id": "management_second", "when": {"all": [{"field": "amountNpr", "op": "gt", "value": "1000000.00"}, {"field": "requesterIsFounder", "op": "eq", "value": true}]}, "add": {"id": "management_second", "kind": "role", "role": "management", "reason": "A second Management approval replaces the Founder, who asked for this waiver (AD8)"}, "position": "end", "reason": "The Founder asked for this waiver, of NPR {amountNpr}, above NPR 1,000,000.00"}], "distinctApprovers": true, "sla": {"remindAfterHours": 24, "escalateAfterHours": 72, "escalateTo": {"role": "founder"}}}'::jsonb;
	r record;
	v_version_id uuid;
	v_moved bigint := 0;
	v_kept bigint := 0;
BEGIN
	FOR r IN
		SELECT d."id" AS definition_id, d."tenant_id", d."organization_id", v."id" AS current_id, v."spec"
		FROM "app"."workflow_definitions" d
		JOIN "app"."workflow_versions" v ON v."id" = d."current_version_id"
		WHERE d."key" = 'uat_waiver' AND v."status" = 'published'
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
	RAISE NOTICE '0302: % uat_waiver workflow(s) moved to the project-value labels; % with an edited route kept', v_moved, v_kept;
END
$$;
