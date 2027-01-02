-- 0986_diagnostics_permissions_and_opt_in: Founder-only diagnostics permissions and user telemetry opt-in flag.
--
-- 1. Adds the 5 diagnostics.* permissions to Founder for tenants that already hold role_permissions rows
--    (same rules as 0983: tenants with none run on DEFAULT_ROLE_PERMISSIONS; authz_versions bumps once per tenant).
--    No non-Founder grants and no runtime operator allowlist enrollment.
-- 2. Adds telemetry_opt_in boolean NOT NULL DEFAULT true to app.users so production accounts start opted in
--    (toggleable off in Settings > Telemetry).
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0986', true),
	set_config('bos.correlation_id', 'migration-0986:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint

ALTER TABLE app.users
  ADD COLUMN IF NOT EXISTS telemetry_opt_in boolean NOT NULL DEFAULT true;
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
        ('founder', 'diagnostics.read'),
        ('founder', 'diagnostics.portal.read'),
        ('founder', 'diagnostics.values.read'),
        ('founder', 'diagnostics.export'),
        ('founder', 'diagnostics.manage')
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
      INSERT INTO app.authz_versions (tenant_id, version, updated_at)
      VALUES (target.tenant_id, 1, now())
      ON CONFLICT (tenant_id)
      DO UPDATE SET version = app.authz_versions.version + 1, updated_at = now();
    END IF;
  END LOOP;
END $$;
