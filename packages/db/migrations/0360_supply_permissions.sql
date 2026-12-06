-- 0360_supply_permissions: default grants of the 17 Supply permission keys (P7 S00).
--
-- The pairs below are the Supply keys each role holds in DEFAULT_ROLE_PERMISSIONS (packages/contracts authz.ts),
-- Founder included. Same rules as 0239: only tenants that already hold role_permissions rows get them (a tenant with
-- none still runs on the code defaults, and a row written there would strip every other role); rows are `seeded`;
-- a role that already holds the permission keeps its row, whatever its scope; the authz version moves once, only
-- for a tenant that gained a row. No role gains approvals.requests.act.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- set_config(..., true) lasts to the end of the migrator's transaction, so the grants below are written to the
-- trail as system:migration-0360. bos.organization_id is set per tenant in the loop.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0360', true),
	set_config('bos.correlation_id', 'migration-0360:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint

LOCK TABLE app.role_permissions IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
  target record;
  inserted_rows integer;
BEGIN
  FOR target IN
    SELECT org.tenant_id, org.id AS organization_id
    FROM app.organizations org
    WHERE org.is_default
      AND EXISTS (SELECT 1 FROM app.role_permissions rp WHERE rp.tenant_id = org.tenant_id)
    ORDER BY org.tenant_id
  LOOP
    PERFORM set_config('bos.organization_id', target.organization_id::text, true);

    INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope, seeded)
    SELECT target.tenant_id, grant_row.role_key, grant_row.permission, 'all', true
    FROM (
      VALUES
        ('founder', 'catalogue.read'),
        ('founder', 'catalogue.write'),
        ('founder', 'catalogue.price.write'),
        ('founder', 'inventory.stock.read'),
        ('founder', 'inventory.cost.read'),
        ('founder', 'inventory.warehouse.manage'),
        ('founder', 'inventory.stock.move'),
        ('founder', 'inventory.delivery.prepare'),
        ('founder', 'inventory.delivery.dispatch'),
        ('founder', 'inventory.delivery.acknowledge'),
        ('founder', 'inventory.return.manage'),
        ('founder', 'inventory.adjustment.request'),
        ('founder', 'inventory.count.manage'),
        ('founder', 'inventory.count.enter'),
        ('founder', 'inventory.reorder.manage'),
        ('founder', 'inventory.report.read'),
        ('founder', 'procurement.report.read'),
        ('management', 'catalogue.read'),
        ('management', 'catalogue.price.write'),
        ('management', 'inventory.stock.read'),
        ('management', 'inventory.cost.read'),
        ('management', 'inventory.report.read'),
        ('management', 'procurement.report.read'),
        ('finance', 'catalogue.read'),
        ('finance', 'catalogue.write'),
        ('finance', 'catalogue.price.write'),
        ('finance', 'inventory.stock.read'),
        ('finance', 'inventory.cost.read'),
        ('finance', 'inventory.report.read'),
        ('finance', 'procurement.report.read'),
        ('accountant', 'catalogue.read'),
        ('accountant', 'catalogue.write'),
        ('accountant', 'inventory.stock.read'),
        ('accountant', 'inventory.cost.read'),
        ('accountant', 'inventory.adjustment.request'),
        ('accountant', 'inventory.count.manage'),
        ('accountant', 'inventory.report.read'),
        ('accountant', 'procurement.report.read'),
        ('sales', 'catalogue.read'),
        ('sales', 'inventory.stock.read'),
        ('sales', 'inventory.return.manage'),
        ('marketing', 'catalogue.read'),
        ('pmo', 'catalogue.read'),
        ('pmo', 'inventory.stock.read'),
        ('pmo', 'inventory.delivery.prepare'),
        ('pmo', 'inventory.delivery.acknowledge'),
        ('pmo', 'inventory.return.manage'),
        ('operations_head', 'catalogue.read'),
        ('operations_head', 'inventory.stock.read'),
        ('operations_head', 'inventory.cost.read'),
        ('operations_head', 'inventory.warehouse.manage'),
        ('operations_head', 'inventory.count.manage'),
        ('operations_head', 'inventory.report.read'),
        ('operations_head', 'procurement.report.read'),
        ('procurement', 'catalogue.read'),
        ('procurement', 'catalogue.write'),
        ('procurement', 'inventory.stock.read'),
        ('procurement', 'inventory.return.manage'),
        ('procurement', 'inventory.reorder.manage'),
        ('procurement', 'inventory.report.read'),
        ('procurement', 'procurement.report.read'),
        ('warehouse', 'catalogue.read'),
        ('warehouse', 'inventory.stock.read'),
        ('warehouse', 'inventory.stock.move'),
        ('warehouse', 'inventory.delivery.prepare'),
        ('warehouse', 'inventory.delivery.dispatch'),
        ('warehouse', 'inventory.delivery.acknowledge'),
        ('warehouse', 'inventory.count.enter'),
        ('warehouse', 'inventory.reorder.manage'),
        ('warehouse', 'inventory.report.read'),
        ('operations_officer', 'catalogue.read'),
        ('operations_officer', 'inventory.stock.read'),
        ('operations_officer', 'inventory.delivery.prepare'),
        ('hr', 'catalogue.read')
    ) AS grant_row(role_key, permission)
    WHERE NOT EXISTS (
      SELECT 1
      FROM app.role_permissions existing
      WHERE existing.tenant_id = target.tenant_id
        AND existing.role_key = grant_row.role_key
        AND existing.permission = grant_row.permission
    )
    ON CONFLICT (tenant_id, role_key, permission) DO NOTHING;
    GET DIAGNOSTICS inserted_rows = ROW_COUNT;

    IF inserted_rows > 0 THEN
      INSERT INTO app.authz_versions (tenant_id, version)
      VALUES (target.tenant_id, 1)
      ON CONFLICT (tenant_id) DO UPDATE
        SET version = app.authz_versions.version + 1, updated_at = now();
    END IF;
  END LOOP;
END;
$$;
