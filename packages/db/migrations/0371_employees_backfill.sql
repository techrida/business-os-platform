-- 0371_employees_backfill (P7 unit H02): one employee row per staff membership that exists today. Insert-only:
-- no existing table is changed. Runs again safely: a membership that already has a live employee row is skipped.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0371', true),
	set_config('bos.correlation_id', 'migration-0371:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT org.tenant_id, org.id AS organization_id
    FROM app.organizations org
    ORDER BY org.tenant_id, org.id
  LOOP
    PERFORM set_config('bos.tenant_id', target.tenant_id::text, true);
    PERFORM set_config('bos.organization_id', target.organization_id::text, true);

    INSERT INTO app.employees (tenant_id, organization_id, employee_no, user_id, legal_name, status, suspend_reason, record_complete)
    SELECT
      src.tenant_id,
      src.organization_id,
      'E-' || lpad(src.n::text, greatest(4, length(src.n::text)), '0'),
      src.user_id,
      left(coalesce(nullif(btrim(src.display_name), ''), nullif(btrim(src.email), ''), 'Unnamed staff member'), 200),
      CASE
        WHEN src.status = 'active' THEN 'active'
        WHEN src.status = 'invited' THEN 'onboarding'
        WHEN src.status = 'inactive' AND src.lock_reason IS NOT NULL THEN 'active'
        ELSE 'suspended'
      END,
      CASE WHEN src.status = 'inactive' AND src.lock_reason IS NULL THEN 'Login deactivated' ELSE NULL END,
      false
    FROM (
      SELECT
        ue.tenant_id,
        ue.organization_id,
        ue.user_id,
        u.display_name,
        u.email,
        u.status,
        u.lock_reason,
        (SELECT count(*) FROM app.employees x
          WHERE x.tenant_id = target.tenant_id AND x.organization_id = target.organization_id)
          + row_number() OVER (ORDER BY u.created_at, u.id) AS n
      FROM app.user_entities ue
      JOIN app.users u ON u.tenant_id = ue.tenant_id AND u.id = ue.user_id
      JOIN app.idp_orgs io ON io.tenant_id = u.tenant_id AND io.id = u.idp_org_id
      WHERE ue.tenant_id = target.tenant_id AND ue.organization_id = target.organization_id
        AND io.kind = 'staff'
        AND u.hidden_reason IS NULL
        AND u.invite_cancelled_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM app.employees e
          WHERE e.tenant_id = ue.tenant_id AND e.organization_id = ue.organization_id
            AND e.user_id = ue.user_id AND e.status <> 'exited'
        )
    ) src;
  END LOOP;
  PERFORM set_config('bos.tenant_id', '', true);
  PERFORM set_config('bos.organization_id', '', true);
END;
$$;
--> statement-breakpoint
DO $$
DECLARE
  missing integer;
BEGIN
  SELECT count(*) INTO missing
  FROM app.user_entities ue
  JOIN app.users u ON u.tenant_id = ue.tenant_id AND u.id = ue.user_id
  JOIN app.idp_orgs io ON io.tenant_id = u.tenant_id AND io.id = u.idp_org_id
  WHERE io.kind = 'staff'
    AND u.hidden_reason IS NULL
    AND u.invite_cancelled_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM app.employees e
      WHERE e.tenant_id = ue.tenant_id AND e.organization_id = ue.organization_id
        AND e.user_id = ue.user_id AND e.status <> 'exited'
    );
  IF missing > 0 THEN
    RAISE EXCEPTION 'migration 0371: % staff membership(s) have no employee row', missing;
  END IF;
END;
$$;
