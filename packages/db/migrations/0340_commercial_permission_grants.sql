-- 0340_commercial_permission_grants: Commercial's 15 P7 permissions (unit C00, names/commercial/keys.md section 1,
-- card A-23 option a) for the existing roles, as DEFAULT_ROLE_PERMISSIONS in packages/contracts now holds them. Same
-- rules as 0239: only tenants that already hold role_permissions rows get them (a tenant with none runs on the code
-- defaults, and a row written there would strip every other role); rows are `seeded`; a role that already holds a
-- permission keeps its row, whatever its scope; the authz version moves once, only for a tenant that gained a row.
-- It names only roles that exist before P7 and reads no row of another P7 migration. The Founder gets all 15 at 'all'
-- too: once a tenant holds rows, the rows are the whole truth for every role, the Founder included (RESOLUTIONS-R3 R-01). templates.manage goes to the Founder only (R-64).
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- set_config(..., true) lasts to the end of the migrator's transaction, so the grants below are written to the
-- trail as system:migration-0340. bos.organization_id is set per tenant in the loop.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0340', true),
	set_config('bos.correlation_id', 'migration-0340:' || gen_random_uuid()::text, true),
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
    SELECT target.tenant_id, grants.role_key, grants.permission, grants.scope, true
    FROM (VALUES
      ('founder', 'comments.moderate', 'all'),
      ('founder', 'reports.commercial.read', 'all'),
      ('founder', 'reports.export', 'all'),
      ('founder', 'templates.manage', 'all'),
      ('founder', 'contract.read', 'all'),
      ('founder', 'contract.draft', 'all'),
      ('founder', 'contract.submit', 'all'),
      ('founder', 'contract.send', 'all'),
      ('founder', 'contract.sign', 'all'),
      ('founder', 'contract.terminate', 'all'),
      ('founder', 'portal.contract.read', 'all'),
      ('founder', 'portal.contract.sign', 'all'),
      ('founder', 'project.billing_rates.manage', 'all'),
      ('founder', 'receivables.hold.manage', 'all'),
      ('founder', 'receivables.reminder.send', 'all'),
      ('management', 'comments.moderate', 'all'),
      ('management', 'reports.commercial.read', 'all'),
      ('management', 'reports.export', 'all'),
      -- no ('management', 'templates.manage') row: only the Founder picks document templates (RESOLUTIONS-R3 R-64)
      ('management', 'contract.read', 'all'),
      ('management', 'contract.draft', 'all'),
      ('management', 'contract.submit', 'all'),
      ('management', 'contract.send', 'all'),
      ('management', 'contract.sign', 'all'),
      ('management', 'contract.terminate', 'all'),
      ('management', 'project.billing_rates.manage', 'all'),
      ('finance', 'reports.commercial.read', 'all'),
      ('finance', 'reports.export', 'all'),
      ('finance', 'contract.read', 'all'),
      ('finance', 'project.billing_rates.manage', 'all'),
      ('finance', 'receivables.hold.manage', 'all'),
      ('finance', 'receivables.reminder.send', 'all'),
      ('accountant', 'reports.commercial.read', 'all'),
      ('accountant', 'contract.read', 'all'),
      ('accountant', 'receivables.hold.manage', 'all'),
      ('accountant', 'receivables.reminder.send', 'all'),
      ('sales', 'reports.commercial.read', 'own'),
      ('sales', 'contract.read', 'own'),
      ('sales', 'contract.draft', 'own'),
      ('sales', 'contract.submit', 'own'),
      ('sales', 'contract.send', 'own'),
      ('marketing', 'reports.commercial.read', 'own'),
      ('pmo', 'contract.read', 'all'),
      ('pmo', 'contract.draft', 'all'),
      ('pmo', 'contract.submit', 'all'),
      ('pmo', 'contract.send', 'all'),
      ('operations_head', 'contract.read', 'all'),
      ('customer_user', 'portal.contract.read', 'customer_org'),
      ('customer_admin', 'portal.contract.read', 'customer_org'),
      ('customer_admin', 'portal.contract.sign', 'customer_org')
    ) AS grants(role_key, permission, scope)
    WHERE NOT EXISTS (
      SELECT 1
      FROM app.role_permissions existing
      WHERE existing.tenant_id = target.tenant_id
        AND existing.role_key = grants.role_key
        AND existing.permission = grants.permission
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
