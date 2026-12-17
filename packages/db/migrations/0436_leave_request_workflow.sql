SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0436', true),
	set_config('bos.correlation_id', 'migration-0436:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------------------------
-- Approval workflow: v1 of leave_request (P7 H12), a word-for-word copy of LEAVE_REQUEST_WORKFLOW_SPEC in
-- apps/api/src/modules/access-settings/access-catalogue.ts. Per entity, only for an entity that already has
-- workflows; an entity that already has it is left alone, so running it again changes nothing.
-- tools/seed-zitadel/src/db-seed.test.ts (P1) pins the literal to the seed copy.
-- ---------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  target record;
  seed record;
  definition_id uuid;
  version_id uuid;
BEGIN
  FOR seed IN
    SELECT * FROM (VALUES
      (1, 'leave_request', 'Leave request', '{
  "documentType": "leave_request",
  "steps": [
    {
      "id": "line_manager",
      "kind": "fact_user",
      "fact": "lineManagerUserId",
      "fallbackRoles": [
        "operations_head",
        "management"
      ],
      "reason": "Line manager approval"
    },
    {
      "id": "hr",
      "kind": "role",
      "role": "hr",
      "reason": "HR checks the balance and the leave rules"
    }
  ],
  "rules": [],
  "distinctApprovers": false,
  "sla": {
    "remindAfterHours": 24,
    "escalateAfterHours": 72,
    "escalateTo": {
      "role": "management"
    }
  }
}'::jsonb)
    ) AS seeds(ord, key, name, spec)
    ORDER BY ord
  LOOP
    FOR target IN
      SELECT DISTINCT wd.tenant_id, wd.organization_id
      FROM app.workflow_definitions wd
      WHERE NOT EXISTS (
        SELECT 1 FROM app.workflow_definitions p5
        WHERE p5.tenant_id = wd.tenant_id
          AND p5.organization_id = wd.organization_id
          AND (p5.document_type = seed.key OR p5.key = seed.key)
      )
      ORDER BY wd.tenant_id, wd.organization_id
    LOOP
      PERFORM set_config('bos.tenant_id', target.tenant_id::text, true);
      PERFORM set_config('bos.organization_id', target.organization_id::text, true);

      INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
      VALUES (target.tenant_id, target.organization_id, seed.key, seed.name, seed.key)
      RETURNING id INTO definition_id;

      INSERT INTO app.workflow_versions
        (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
      VALUES (target.tenant_id, target.organization_id, definition_id, 1, 'published', seed.spec, now(), NULL)
      RETURNING id INTO version_id;

      UPDATE app.workflow_definitions SET current_version_id = version_id WHERE id = definition_id;
    END LOOP;
  END LOOP;
END $$;
