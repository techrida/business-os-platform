-- 0626_asset_workflows (P7 unit F24): v1 of the asset_depreciation_run and asset_disposal workflows for entities
-- that already have workflows. Word-for-word copies of ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC and
-- ASSET_DISPOSAL_WORKFLOW_SPEC in tools/seed-zitadel/src/workflow-specs.ts;
-- tools/seed-zitadel/src/finance-migration-parity.test.ts pins them.

-- set_config(..., true) lasts to the end of the migrator's transaction, so the workflow writes below are recorded as
-- system:migration-0626.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0626', true),
	set_config('bos.correlation_id', 'migration-0626:' || gen_random_uuid()::text, true),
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
      (1, 'asset_depreciation_run', 'Depreciation run', '{
  "documentType": "asset_depreciation_run",
  "steps": [
    {
      "id": "finance",
      "kind": "role",
      "role": "finance",
      "reason": "Finance approves a depreciation run before it is posted"
    }
  ],
  "rules": [],
  "distinctApprovers": true,
  "sla": {
    "remindAfterHours": 24,
    "escalateAfterHours": 72,
    "escalateTo": {
      "role": "founder"
    }
  }
}'::jsonb),
      (2, 'asset_disposal', 'Asset disposal', '{
  "documentType": "asset_disposal",
  "steps": [
    {
      "id": "finance",
      "kind": "role",
      "role": "finance",
      "reason": "Finance checks the disposal of a fixed asset"
    },
    {
      "id": "management",
      "kind": "role",
      "role": "management",
      "reason": "Management approves the disposal of a fixed asset"
    }
  ],
  "rules": [],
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
        SELECT 1 FROM app.workflow_definitions existing
        WHERE existing.tenant_id = wd.tenant_id
          AND existing.organization_id = wd.organization_id
          AND (existing.document_type = seed.key OR existing.key = seed.key)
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
