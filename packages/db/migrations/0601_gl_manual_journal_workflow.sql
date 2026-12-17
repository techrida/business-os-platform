-- 0601_gl_manual_journal_workflow (P7 unit F10): v1 of the gl_manual_journal workflow for entities that already
-- have workflows. A word-for-word copy of GL_MANUAL_JOURNAL_WORKFLOW_SPEC in
-- tools/seed-zitadel/src/workflow-specs.ts; tools/seed-zitadel/src/finance-migration-parity.test.ts pins it.

-- set_config(..., true) lasts to the end of the migrator's transaction, so the workflow writes below are recorded as
-- system:migration-0601.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0601', true),
	set_config('bos.correlation_id', 'migration-0601:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true),
	set_config('lock_timeout', '5s', true);
--> statement-breakpoint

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
      (1, 'gl_manual_journal', 'Manual journal approval', '{
  "documentType": "gl_manual_journal",
  "steps": [
    {
      "id": "finance",
      "kind": "role",
      "role": "finance",
      "reason": "Base route: Finance approves every manual journal"
    }
  ],
  "rules": [
    {
      "id": "management",
      "when": {
        "field": "amountNpr",
        "op": "gt",
        "value": "100000.00"
      },
      "add": {
        "id": "management",
        "kind": "role",
        "role": "management",
        "reason": "Management approval because the manual journal exceeds NPR 100,000.00"
      },
      "position": "end",
      "reason": "Manual journal of NPR {amountNpr} is above NPR 100,000.00"
    },
    {
      "id": "founder",
      "when": {
        "all": [
          {
            "field": "amountNpr",
            "op": "gt",
            "value": "1000000.00"
          },
          {
            "field": "requesterIsFounder",
            "op": "eq",
            "value": false
          }
        ]
      },
      "add": {
        "id": "founder",
        "kind": "role",
        "role": "founder",
        "reason": "Founder approval because the manual journal exceeds NPR 1,000,000.00"
      },
      "position": "end",
      "reason": "Manual journal of NPR {amountNpr} is above NPR 1,000,000.00"
    },
    {
      "id": "management_second",
      "when": {
        "all": [
          {
            "field": "amountNpr",
            "op": "gt",
            "value": "1000000.00"
          },
          {
            "field": "requesterIsFounder",
            "op": "eq",
            "value": true
          }
        ]
      },
      "add": {
        "id": "management_second",
        "kind": "role",
        "role": "management",
        "reason": "A second Management approval replaces the Founder, who prepared this manual journal (AD8)"
      },
      "position": "end",
      "reason": "The Founder prepared this manual journal, of NPR {amountNpr}, above NPR 1,000,000.00"
    }
  ],
  "distinctApprovers": true,
  "sla": {
    "remindAfterHours": 24,
    "escalateAfterHours": 72,
    "escalateTo": {
      "role": "founder"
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
