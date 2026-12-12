-- 0391_leave_types_seed (P7 unit H11): the nine leave types, as drafts with no rule, for every existing entity.
-- confirmed_at stays NULL: the shipped "sensitive" flags are marked defaults until HR saves each type. Re-runnable.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0391', true),
	set_config('bos.correlation_id', 'migration-0391:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN SELECT org.tenant_id, org.id AS organization_id FROM app.organizations org ORDER BY org.tenant_id, org.id LOOP
    PERFORM set_config('bos.tenant_id', target.tenant_id::text, true);
    PERFORM set_config('bos.organization_id', target.organization_id::text, true);
    INSERT INTO app.leave_types (tenant_id, organization_id, key, name, paid, sensitive)
    SELECT target.tenant_id, target.organization_id, v.key, v.name, v.paid, v.sensitive
      FROM (VALUES
        ('annual', 'Annual leave', true, false),
        ('sick', 'Sick leave', true, true),
        ('casual', 'Casual leave', true, false),
        ('maternity', 'Maternity leave', true, true),
        ('paternity', 'Paternity leave', true, true),
        ('bereavement', 'Bereavement leave', true, true),
        ('unpaid', 'Unpaid leave', false, false),
        ('compensatory', 'Compensatory leave', true, false),
        ('other', 'Other leave', true, false)
      ) AS v(key, name, paid, sensitive)
    ON CONFLICT (tenant_id, organization_id, key) DO NOTHING;
  END LOOP;
  PERFORM set_config('bos.tenant_id', '', true);
  PERFORM set_config('bos.organization_id', '', true);
END;
$$;
