-- 0239_portal_avatar_permission: portal users set their own profile picture (PROD-U45).
--
-- `profile.avatar.write` scope own for the portal roles (customer_user, customer_admin, vendor_user), as the code
-- defaults now hold it (packages/contracts authz.ts). Same rules as 0088 and 0224: only tenants that already hold
-- role_permissions rows get it (a tenant with none still runs on the code defaults, and a row written there would
-- strip every other role); rows are `seeded`; a role that already holds the permission keeps its row, whatever its
-- scope; the authz version moves once, only for a tenant that gained a row.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

-- set_config(..., true) lasts to the end of the migrator's transaction, so the grants below are written to the
-- trail as system:migration-0239. bos.organization_id is set per tenant in the loop.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0239', true),
	set_config('bos.correlation_id', 'migration-0239:' || gen_random_uuid()::text, true),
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
    SELECT target.tenant_id, portal_role.role_key, 'profile.avatar.write', 'own', true
    FROM (VALUES ('customer_user'), ('customer_admin'), ('vendor_user')) AS portal_role(role_key)
    WHERE NOT EXISTS (
      SELECT 1
      FROM app.role_permissions existing
      WHERE existing.tenant_id = target.tenant_id
        AND existing.role_key = portal_role.role_key
        AND existing.permission = 'profile.avatar.write'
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
