-- PROD-U25: a quotation drafted before supply types has none. Where the type can still be set (every version is
-- draft or returned and no sales order exists, the rule of quotations_guard in 0231) it becomes 'mixed', the
-- default every new quotation gets. Quotations past that point, sales orders and invoices keep their stored value.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0233', true),
	set_config('bos.correlation_id', 'migration-0233:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
DO $$
DECLARE entity record;
BEGIN
 FOR entity IN SELECT o.id FROM app.organizations o ORDER BY o.tenant_id, o.id LOOP
   PERFORM set_config('bos.organization_id', entity.id::text, true);
   UPDATE app.quotations q SET supply_type = 'mixed'
    WHERE q.organization_id = entity.id
      AND q.supply_type IS NULL
      AND NOT EXISTS (SELECT 1 FROM app.quotation_versions v
                       WHERE v.tenant_id = q.tenant_id AND v.quotation_id = q.id
                         AND v.status NOT IN ('draft','returned'))
      AND NOT EXISTS (SELECT 1 FROM app.sales_orders o
                       WHERE o.tenant_id = q.tenant_id AND o.quotation_id = q.id);
 END LOOP;
END;
$$;
