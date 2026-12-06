-- 0345_finance_permissions: grants of the P7 Finance permission keys for existing tenants (unit F00).
--
-- The rows are exactly DEFAULT_ROLE_PERMISSIONS restricted to FINANCE_P7_PERMISSIONS (packages/contracts authz.ts),
-- Founder rows included: a tenant that holds role_permissions rows reads only its rows, never the code defaults.
-- The payroll keys go to no role but the Founder (card A-11); payroll.payslip.read goes at scope own to every
-- staff role, hr included. Same rules as 0224 and 0239: only tenants that already hold role_permissions rows get
-- rows (a tenant with none runs on the code defaults); rows are seeded; a role that already holds a key keeps its
-- row, whatever its scope; the authz version moves once, only for a tenant that gained a row.
-- No role row needs a row of another wire migration (role_key has no foreign key), so it applies before or after
-- 0355 alike. tools/seed-zitadel/src/finance-migration-parity.test.ts pins the VALUES block to the code defaults.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- set_config(..., true) lasts to the end of the migrator's transaction, so the grants below are written to the
-- trail as system:migration-0345. bos.organization_id is set per tenant in the loop.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0345', true),
	set_config('bos.correlation_id', 'migration-0345:' || gen_random_uuid()::text, true),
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
      ('founder', 'gl.account.read', 'all'),
      ('founder', 'gl.account.write', 'all'),
      ('founder', 'gl.rules.write', 'all'),
      ('founder', 'gl.journal.read', 'all'),
      ('founder', 'gl.report.read', 'all'),
      ('founder', 'gl.journal.prepare', 'all'),
      ('founder', 'gl.books.manage', 'all'),
      ('founder', 'gl.exception.resolve', 'all'),
      ('founder', 'gl.books.open', 'all'),
      ('founder', 'gl.period.close', 'all'),
      ('founder', 'gl.period.post_soft_closed', 'all'),
      ('founder', 'ap.read', 'all'),
      ('founder', 'payables.payout.record', 'all'),
      ('founder', 'payables.payout.confirm', 'all'),
      ('founder', 'bank.read', 'all'),
      ('founder', 'bank.entry.record', 'all'),
      ('founder', 'bank.entry.confirm', 'all'),
      ('founder', 'bank.statement.import', 'all'),
      ('founder', 'bank.reconcile', 'all'),
      ('founder', 'tax.register.read', 'all'),
      ('founder', 'tax.return.prepare', 'all'),
      ('founder', 'tax.return.file', 'all'),
      ('founder', 'fx.revalue', 'all'),
      ('founder', 'asset.read', 'all'),
      ('founder', 'asset.write', 'all'),
      ('founder', 'asset.depreciate', 'all'),
      ('founder', 'payroll.config.write', 'all'),
      ('founder', 'payroll.salary.read', 'all'),
      ('founder', 'payroll.salary.write', 'all'),
      ('founder', 'payroll.run.read', 'all'),
      ('founder', 'payroll.run.prepare', 'all'),
      ('founder', 'payroll.payslip.publish', 'all'),
      ('founder', 'payroll.payslip.read', 'all'),
      ('founder', 'payroll.report.read', 'all'),
      ('founder', 'payroll.payout.read', 'all'),
      ('management', 'gl.account.read', 'all'),
      ('management', 'gl.journal.read', 'all'),
      ('management', 'gl.report.read', 'all'),
      ('management', 'ap.read', 'all'),
      ('management', 'payroll.payslip.read', 'own'),
      ('finance', 'gl.account.read', 'all'),
      ('finance', 'gl.account.write', 'all'),
      ('finance', 'gl.rules.write', 'all'),
      ('finance', 'gl.journal.read', 'all'),
      ('finance', 'gl.report.read', 'all'),
      ('finance', 'gl.journal.prepare', 'all'),
      ('finance', 'gl.books.manage', 'all'),
      ('finance', 'gl.exception.resolve', 'all'),
      ('finance', 'gl.period.close', 'all'),
      ('finance', 'gl.period.post_soft_closed', 'all'),
      ('finance', 'ap.read', 'all'),
      ('finance', 'payables.payout.record', 'all'),
      ('finance', 'payables.payout.confirm', 'all'),
      ('finance', 'bank.read', 'all'),
      ('finance', 'bank.entry.record', 'all'),
      ('finance', 'bank.entry.confirm', 'all'),
      ('finance', 'bank.statement.import', 'all'),
      ('finance', 'bank.reconcile', 'all'),
      ('finance', 'tax.register.read', 'all'),
      ('finance', 'tax.return.prepare', 'all'),
      ('finance', 'tax.return.file', 'all'),
      ('finance', 'fx.revalue', 'all'),
      ('finance', 'asset.read', 'all'),
      ('finance', 'asset.write', 'all'),
      ('finance', 'asset.depreciate', 'all'),
      ('finance', 'payroll.payslip.read', 'own'),
      ('accountant', 'gl.account.read', 'all'),
      ('accountant', 'gl.account.write', 'all'),
      ('accountant', 'gl.rules.write', 'all'),
      ('accountant', 'gl.journal.read', 'all'),
      ('accountant', 'gl.report.read', 'all'),
      ('accountant', 'gl.journal.prepare', 'all'),
      ('accountant', 'ap.read', 'all'),
      ('accountant', 'payables.payout.record', 'all'),
      ('accountant', 'bank.read', 'all'),
      ('accountant', 'bank.entry.record', 'all'),
      ('accountant', 'bank.statement.import', 'all'),
      ('accountant', 'bank.reconcile', 'all'),
      ('accountant', 'tax.register.read', 'all'),
      ('accountant', 'tax.return.prepare', 'all'),
      ('accountant', 'asset.read', 'all'),
      ('accountant', 'asset.write', 'all'),
      ('accountant', 'payroll.payslip.read', 'own'),
      ('sales', 'payroll.payslip.read', 'own'),
      ('marketing', 'payroll.payslip.read', 'own'),
      ('pmo', 'payroll.payslip.read', 'own'),
      ('operations_head', 'asset.read', 'all'),
      ('operations_head', 'payroll.payslip.read', 'own'),
      ('procurement', 'payroll.payslip.read', 'own'),
      ('warehouse', 'payroll.payslip.read', 'own'),
      ('operations_officer', 'payroll.payslip.read', 'own'),
      ('hr', 'payroll.payslip.read', 'own')
    ) AS grants(role_key, permission, scope)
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
