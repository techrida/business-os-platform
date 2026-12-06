-- 0316_platform_founder_permissions: the nine Platform P7 permissions for the Founder (P7, X-P10).
--
-- audit.export, the seven integrations.* keys and admin.alerts.write, at `all` for the Founder only, as
-- DEFAULT_ROLE_PERMISSIONS in packages/contracts now holds them (the Founder holds every permission there). A tenant
-- with rows reads Founder's grants from its rows too, so Founder needs its rows (the 0175 rule).
--
-- Only tenants that already hold role_permissions rows get them: a tenant with none still runs on the code defaults
-- (which now hold the keys), and the grant loader leaves the defaults as soon as one row exists, so a row written
-- there would strip every other role (the 0083 and 0088 rule). Rows are `seeded`. A Founder row that already exists
-- is kept. The authz version moves once, and only for a tenant that gained a row, so the API's grant cache reloads.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- set_config(..., true) lasts to the end of the migrator's transaction, so every write below is recorded as
-- system:migration-0316. bos.organization_id is set per tenant in the loop (the grant table is tenant-scoped).
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0316', true),
	set_config('bos.correlation_id', 'migration-0316:' || gen_random_uuid()::text, true),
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
    SELECT target.tenant_id, grants.role_key, grants.permission, 'all', true
    FROM (VALUES
      ('founder', 'audit.export'),
      ('founder', 'integrations.webhooks.read'),
      ('founder', 'integrations.webhooks.write'),
      ('founder', 'integrations.webhooks.replay'),
      ('founder', 'integrations.connections.read'),
      ('founder', 'integrations.connections.write'),
      ('founder', 'integrations.api_clients.read'),
      ('founder', 'integrations.api_clients.write'),
      ('founder', 'admin.alerts.write')
    ) AS grants(role_key, permission)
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
