SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0229', true),
	set_config('bos.correlation_id', 'migration-0229:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS app.sales_units (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES app.tenants(id),
 code text NOT NULL,
 retired_at timestamptz,
 version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (tenant_id,id),
 UNIQUE (tenant_id,code)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS app.hs_codes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES app.tenants(id),
 code text NOT NULL CHECK (code ~ '^[0-9]{4}([0-9]{2}){0,2}$'),
 description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 300),
 retired_at timestamptz,
 version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (tenant_id,id),
 UNIQUE (tenant_id,code)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS sales_units_active_code_idx ON app.sales_units (tenant_id, lower(code)) WHERE retired_at IS NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.sales_reference_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
 IF TG_OP = 'DELETE' OR OLD.code IS DISTINCT FROM NEW.code OR OLD.tenant_id IS DISTINCT FROM NEW.tenant_id THEN
   RAISE EXCEPTION 'Cannot delete a sales reference or change its tenant or code' USING ERRCODE='check_violation';
 END IF;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.sales_reference_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER sales_reference_guard BEFORE UPDATE OR DELETE ON app.sales_units FOR EACH ROW EXECUTE FUNCTION app.sales_reference_guard();
--> statement-breakpoint
SELECT audit.attach('app.sales_units');
--> statement-breakpoint
CREATE OR REPLACE TRIGGER sales_reference_guard BEFORE UPDATE OR DELETE ON app.hs_codes FOR EACH ROW EXECUTE FUNCTION app.sales_reference_guard();
--> statement-breakpoint
SELECT audit.attach('app.hs_codes');
--> statement-breakpoint
DO $$
DECLARE tenant record;
BEGIN
 FOR tenant IN SELECT t.id, (SELECT o.id FROM app.organizations o WHERE o.tenant_id=t.id ORDER BY o.is_default DESC,o.id LIMIT 1) AS entity FROM app.tenants t ORDER BY t.id LOOP
   PERFORM set_config('bos.organization_id', tenant.entity::text, true);
   INSERT INTO app.sales_units (tenant_id,code)
   SELECT tenant.id, unnest(ARRAY['pcs','nos','set','box','lot','hour','day','week','month','year','job','visit','kg','m','ltr'])
   ON CONFLICT (tenant_id,code) DO NOTHING;

   WITH legacy(code) AS (
     SELECT uom FROM app.quotation_lines WHERE tenant_id=tenant.id
     UNION SELECT uom FROM app.sales_order_lines WHERE tenant_id=tenant.id
     UNION SELECT uom FROM app.invoice_lines WHERE tenant_id=tenant.id
   )
   INSERT INTO app.sales_units (tenant_id,code,retired_at)
   SELECT tenant.id, l.code, CASE WHEN length(l.code) NOT BETWEEN 1 AND 20
     OR l.code ~ '^[[:space:]]|[[:space:]]$'
     OR row_number() OVER (PARTITION BY lower(l.code) ORDER BY l.code COLLATE "C") > 1
     OR EXISTS (SELECT FROM app.sales_units s WHERE s.tenant_id=tenant.id AND lower(s.code)=lower(l.code) AND s.retired_at IS NULL)
     THEN now() END
   FROM legacy l ON CONFLICT (tenant_id,code) DO NOTHING;
 END LOOP;
END;
$$;
