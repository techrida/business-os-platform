-- set_config(..., true) lasts to the end of the migrator's transaction, so the workflow writes below are recorded as
-- system:migration-0451.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0451', true),
	set_config('bos.correlation_id', 'migration-0451:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true),
	set_config('lock_timeout', '5s', true);
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------------------------
-- Approval workflow: v1 of travel_advance (P7 H16), a word-for-word copy of TRAVEL_ADVANCE_WORKFLOW_SPEC in
-- apps/api/src/modules/access-settings/access-catalogue.ts. Per entity, only for an entity that already has workflows;
-- an entity that already has it is left alone, so running it again changes nothing. tools/seed-zitadel/src/db-seed.test.ts (P1) pins the literal to the seed copy.
-- ---------------------------------------------------------------------------------------------------------------
-- Seeded per entity, only for an entity that already has workflows; an entity that already has the workflow is left
-- alone, so running it again changes nothing.
DO $$
DECLARE
  target record;
  seed record;
  definition_id uuid;
  version_id uuid;
BEGIN
  FOR seed IN
    SELECT * FROM (VALUES
      (1, 'travel_advance', 'Travel advance', '{
  "documentType": "travel_advance",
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
      "id": "accountant",
      "kind": "role",
      "role": "accountant",
      "reason": "The Accountant checks the request"
    },
    {
      "id": "finance",
      "kind": "role",
      "role": "finance",
      "reason": "Finance accepts the advance"
    }
  ],
  "rules": [
    {
      "id": "management",
      "when": {
        "any": [
          {
            "field": "band",
            "op": "in",
            "value": [
              "management",
              "founder"
            ]
          },
          {
            "field": "overPolicy",
            "op": "eq",
            "value": true
          }
        ]
      },
      "add": {
        "id": "management",
        "kind": "role",
        "role": "management",
        "reason": "Management approval because the amount is above the Management band or over a policy limit"
      },
      "position": "end",
      "reason": "NPR {amountNpr} is above the Management band, or a line is over a policy limit"
    },
    {
      "id": "founder",
      "when": {
        "field": "band",
        "op": "eq",
        "value": "founder"
      },
      "add": {
        "id": "founder",
        "kind": "role",
        "role": "founder",
        "reason": "Founder approval because the amount is above the Founder band"
      },
      "position": "end",
      "reason": "NPR {amountNpr} is above the Founder band"
    }
  ],
  "distinctApprovers": true,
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
