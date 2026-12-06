-- 0716_catalog_item_prices: dated sale prices of an item per currency (unit S20). Append-only: a new price is a new
-- row; the price in force is the newest row with effective_from on or before today.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."catalog_item_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"unit_price" numeric(18, 2) NOT NULL,
	"effective_from" date NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_item_prices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "catalog_item_prices_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "catalog_item_prices_tenant_item_currency_from_unique" UNIQUE("tenant_id", "item_id", "currency", "effective_from"),
	CONSTRAINT "catalog_item_prices_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "catalog_item_prices_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "catalog_item_prices_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "catalog_item_prices_unit_price_check" CHECK ("unit_price" >= 0)
);
--> statement-breakpoint
CREATE FUNCTION "app"."catalog_item_prices_append_only"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION '%: rows are append-only (% refused)', TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'check_violation', CONSTRAINT = 'catalog_item_prices_append_only';
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."catalog_item_prices_append_only"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "catalog_item_prices_append_only" BEFORE UPDATE OR DELETE ON "app"."catalog_item_prices"
FOR EACH ROW EXECUTE FUNCTION "app"."catalog_item_prices_append_only"();
--> statement-breakpoint
SELECT audit.attach('app.catalog_item_prices');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.catalog_item_prices');
