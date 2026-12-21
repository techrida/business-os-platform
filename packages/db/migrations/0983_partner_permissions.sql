-- 0983_partner_permissions: default grants of the 2 unified party/partner permission keys (v0.8.0).
--
-- The pairs below match DEFAULT_ROLE_PERMISSIONS in packages/contracts/src/authz.ts, Founder included. Same rules
-- as 0360: only tenants that already hold role_permissions rows get them (a tenant with none still runs on the
-- code defaults, and a row written there would strip every other role); rows are `seeded`; a role that already
-- holds the permission keeps its row, whatever its scope; the authz version moves once, only for a tenant that
-- gained a row.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0983', true),
	set_config('bos.correlation_id', 'migration-0983:' || gen_random_uuid()::text, true),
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
        ('founder', 'partners.read'),
        ('founder', 'partners.write'),
        ('management', 'partners.read'),
        ('finance', 'partners.read'),
        ('accountant', 'partners.read'),
        ('sales', 'partners.read'),
        ('sales', 'partners.write'),
        ('pmo', 'partners.read'),
        ('operations_head', 'partners.read'),
        ('procurement', 'partners.read'),
        ('procurement', 'partners.write')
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
