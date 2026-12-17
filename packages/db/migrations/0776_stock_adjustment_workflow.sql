-- 0776_stock_adjustment_workflow: publishes v1 of the stock adjustment workflow for every entity (unit S32).
--
-- Finance approves every stock adjustment; Management is added when the fact needsManagement is true (no limit set
-- in Settings, or the adjustment is above it). No role gets a new grant: finance and management already hold
-- approvals.requests.act. The spec is a word-for-word copy of STOCK_ADJUSTMENT_WORKFLOW_SPEC in
-- apps/api/src/modules/inventory/adjustments/stock-adjustment.rules.ts (a test pins the two together). An entity
-- that already has the workflow is left alone, so running it again changes nothing.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

-- set_config(..., true) lasts to the end of the migrator's transaction, so every write below is recorded as
-- system:migration-0776. bos.tenant_id and bos.organization_id are set per entity in the loop.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0776', true),
	set_config('bos.correlation_id', 'migration-0776:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint

DO $$
DECLARE
  target record;
  definition_id uuid;
  version_id uuid;
  spec constant jsonb := '{
    "documentType": "stock_adjustment",
    "steps": [
      {
        "id": "finance",
        "kind": "role",
        "role": "finance",
        "reason": "Base route: Finance approves every stock adjustment"
      }
    ],
    "rules": [
      {
        "id": "management",
        "when": { "all": [{ "field": "needsManagement", "op": "eq", "value": true }] },
        "add": {
          "id": "management",
          "kind": "role",
          "role": "management",
          "reason": "Management approval because no limit is set in Settings or the adjustment is above it"
        },
        "position": "end",
        "reason": "Stock adjustment of NPR {totalValueNpr} needs Management"
      }
    ],
    "distinctApprovers": true,
    "sla": { "remindAfterHours": 24, "escalateAfterHours": 72, "escalateTo": { "role": "founder" } }
  }'::jsonb;
BEGIN
  FOR target IN
    SELECT DISTINCT wd.tenant_id, wd.organization_id
    FROM app.workflow_definitions wd
    WHERE NOT EXISTS (
      SELECT 1 FROM app.workflow_definitions sa
      WHERE sa.tenant_id = wd.tenant_id
        AND sa.organization_id = wd.organization_id
        AND (sa.document_type = 'stock_adjustment' OR sa.key = 'stock_adjustment')
    )
    ORDER BY wd.tenant_id, wd.organization_id
  LOOP
    PERFORM set_config('bos.tenant_id', target.tenant_id::text, true);
    PERFORM set_config('bos.organization_id', target.organization_id::text, true);

    INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
    VALUES (target.tenant_id, target.organization_id, 'stock_adjustment', 'Stock adjustment',
            'stock_adjustment')
    RETURNING id INTO definition_id;

    INSERT INTO app.workflow_versions
      (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
    VALUES (target.tenant_id, target.organization_id, definition_id, 1, 'published', spec, now(), NULL)
    RETURNING id INTO version_id;

    UPDATE app.workflow_definitions SET current_version_id = version_id WHERE id = definition_id;
  END LOOP;
END $$;
