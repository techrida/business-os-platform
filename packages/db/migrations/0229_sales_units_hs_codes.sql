-- Historic units with invalid length or surrounding whitespace are skipped. Case variants share one catalog entry.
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
 code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 20),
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
 code text NOT NULL CHECK (code ~ '^[0-9]{4,10}$'),
 description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 300),
 version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (tenant_id,id),
 UNIQUE (tenant_id,code)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS sales_units_folded_code_idx ON app.sales_units (tenant_id, lower(code));
--> statement-breakpoint
SELECT audit.attach('app.sales_units');
--> statement-breakpoint
SELECT audit.attach('app.hs_codes');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS app.sales_line_titles (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES app.tenants(id),
 title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
 created_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK (version >= 1), updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS sales_line_titles_lookup_idx ON app.sales_line_titles (tenant_id, lower(title));
--> statement-breakpoint
SELECT audit.attach('app.sales_line_titles');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS app.sales_line_defaults (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES app.tenants(id),
 title text NOT NULL, hs_code text, unit text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK (version >= 1), updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS sales_line_defaults_lookup_idx ON app.sales_line_defaults (tenant_id, lower(title));
--> statement-breakpoint
SELECT audit.attach('app.sales_line_defaults');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS app.sales_line_suggestions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES app.tenants(id),
 title text NOT NULL, hs_code text, unit text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS sales_line_suggestions_lookup_idx ON app.sales_line_suggestions (tenant_id, lower(title), coalesce(hs_code,''), lower(unit));
--> statement-breakpoint
SELECT audit.attach('app.sales_line_suggestions');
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
   INSERT INTO app.sales_units (tenant_id,code)
   SELECT tenant.id, l.code FROM legacy l
   WHERE length(l.code) BETWEEN 1 AND 20 AND l.code !~ '^[[:space:]]|[[:space:]]$'
   ORDER BY l.code COLLATE "C" ON CONFLICT DO NOTHING;
 END LOOP;
END;
$$;
