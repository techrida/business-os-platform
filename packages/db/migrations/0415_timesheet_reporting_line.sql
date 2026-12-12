-- 0415_timesheet_reporting_line (P7 unit H08): stage 1 of the timesheet route follows the reporting line.
--
-- For every entity whose CURRENT timesheet_entry version is still the shipped version 1 (its spec equal to `v_old`,
-- word for word as migration 0227 and tools/seed-zitadel wrote it), this publishes `v_new` as the next version,
-- retires the old one and points the definition at the new one, as 0110 does for the tax invoice. Version 2 routes
-- stage 1 to the fact lineManagerUserId, which the timesheet submit fills from ReportingLineService (H03): the
-- functional manager, else the head of the person's access department, so nothing changes until HR assigns a
-- manager. An entity whose route was edited keeps it; an audit row timesheets.route.kept is written for it and the
-- People Gaps list shows it. An entity with no timesheet workflow gets none: the seed creates new entities with
-- version 2 (TIMESHEET_ENTRY_WORKFLOW_SPEC_V2, kept word for word with `v_new` by a test in tools/seed-zitadel).
--
-- In-flight requests are unaffected: every approval request keeps its own workflow_version_id. Running it again
-- finds nothing to do: the current version no longer equals `v_old`, and an edited route already has its audit row.
--
-- Runs as bos_owner in the migrator's transaction. Rows are recorded as system:migration-0415.

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0415', true),
	set_config('bos.correlation_id', 'migration-0415:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint

DO $$
DECLARE
	v_old jsonb := $v_old${"documentType": "timesheet_entry", "steps": [{"id": "line_manager", "kind": "department_head", "fallbackRoles": ["operations_head", "management"], "reason": "Line manager approval: the head of the employee's department"}, {"id": "project_manager", "kind": "fact_user", "fact": "projectManagerUserId", "fallbackRoles": ["operations_head", "management"], "reason": "Project Manager approval of time logged on the project"}], "rules": [], "distinctApprovers": true, "sla": {"remindAfterHours": 24, "escalateAfterHours": 72, "escalateTo": {"role": "operations_head"}}}$v_old$::jsonb;
	v_new jsonb := $v_new${"documentType": "timesheet_entry", "steps": [{"id": "line_manager", "kind": "fact_user", "fact": "lineManagerUserId", "fallbackRoles": ["operations_head", "management"], "reason": "Line manager approval: the reporting line of the employee"}, {"id": "project_manager", "kind": "fact_user", "fact": "projectManagerUserId", "fallbackRoles": ["operations_head", "management"], "reason": "Project Manager approval of time logged on the project"}], "rules": [], "distinctApprovers": true, "sla": {"remindAfterHours": 24, "escalateAfterHours": 72, "escalateTo": {"role": "operations_head"}}}$v_new$::jsonb;
	r record;
	v_version_id uuid;
	v_moved bigint := 0;
	v_kept bigint := 0;
BEGIN
	FOR r IN
		SELECT d."id" AS definition_id, d."tenant_id", d."organization_id", v."id" AS current_id, v."spec"
		FROM "app"."workflow_definitions" d
		JOIN "app"."workflow_versions" v ON v."id" = d."current_version_id"
		WHERE d."document_type" = 'timesheet_entry' AND v."status" = 'published'
		ORDER BY d."tenant_id", d."organization_id"
		FOR UPDATE OF d
	LOOP
		PERFORM set_config('bos.tenant_id', r."tenant_id"::text, true);
		PERFORM set_config('bos.organization_id', r."organization_id"::text, true);
		IF r."spec" <> v_old THEN
			IF r."spec" <> v_new AND NOT EXISTS (
				SELECT 1 FROM "audit"."audit_events" e
				WHERE e."tenant_id" = r."tenant_id" AND e."organization_id" = r."organization_id"
				  AND e."action" = 'timesheets.route.kept' AND e."entity_id" = r.definition_id::text
			) THEN
				PERFORM audit.record(
					'timesheets.route.kept',
					'workflow_definitions',
					r.definition_id::text,
					NULL,
					NULL,
					jsonb_build_object('versionId', r.current_id, 'reason', 'edited_route')
				);
			END IF;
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
	PERFORM set_config('bos.tenant_id', '', true);
	PERFORM set_config('bos.organization_id', '', true);
	RAISE NOTICE '0415: % timesheet workflow(s) moved to the reporting line; % kept (edited or already moved)', v_moved, v_kept;
END
$$;
