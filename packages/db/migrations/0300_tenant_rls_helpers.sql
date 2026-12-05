-- 0300_tenant_rls_helpers: the two helper functions of the tenant rule (unit X-T01). app.current_tenant_id() reads the
-- tenant that withTx set for the transaction. app.enable_tenant_rls() turns row-level security on for one table and
-- creates its one policy, tenant_isolation. No table is created or changed here.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE FUNCTION "app"."current_tenant_id"() RETURNS uuid
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$ SELECT nullif(current_setting('bos.tenant_id', true), '')::uuid $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."current_tenant_id"() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "app"."current_tenant_id"() TO "bos_app";
--> statement-breakpoint
CREATE FUNCTION "app"."enable_tenant_rls"(p_table regclass, p_column name DEFAULT 'tenant_id') RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_schema text;
	v_table text;
BEGIN
	SELECT n.nspname, c.relname INTO v_schema, v_table
	  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
	 WHERE c.oid = p_table;

	IF NOT EXISTS (
		SELECT 1 FROM pg_catalog.pg_attribute a
		 WHERE a.attrelid = p_table AND a.attname = p_column AND a.attnum > 0 AND NOT a.attisdropped) THEN
		RAISE EXCEPTION 'app.enable_tenant_rls(%): no such column: %', p_table, p_column;
	END IF;
	IF EXISTS (
		SELECT 1 FROM pg_catalog.pg_policy p
		 WHERE p.polrelid = p_table AND p.polname = 'tenant_isolation') THEN
		RAISE EXCEPTION 'app.enable_tenant_rls(%): policy tenant_isolation already exists', p_table;
	END IF;

	EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', v_schema, v_table);
	EXECUTE format(
		'CREATE POLICY tenant_isolation ON %I.%I '
		'USING (%I = app.current_tenant_id()) WITH CHECK (%I = app.current_tenant_id())',
		v_schema, v_table, p_column, p_column);
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."enable_tenant_rls"(regclass, name) FROM PUBLIC;
