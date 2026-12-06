-- 0735_stock_movements: stock batches and the append-only stock movement ledger (unit S22). One row per movement,
-- signed quantity and signed NPR value. Balances and cost pools are kept by triggers in 0736.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."stock_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch_no" text NOT NULL,
	"expiry_on" date,
	"manufactured_on" date,
	"vendor_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_batches_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_batches_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_batches_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_batches_tenant_org_item_batch_unique" UNIQUE("tenant_id", "organization_id", "item_id", "batch_no"),
	CONSTRAINT "stock_batches_tenant_org_item_id_unique" UNIQUE("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "stock_batches_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_batches_vendor_fk" FOREIGN KEY ("tenant_id", "vendor_id") REFERENCES "app"."vendors"("tenant_id", "id"),
	CONSTRAINT "stock_batches_batch_no_check" CHECK ("batch_no" = btrim("batch_no") AND length("batch_no") BETWEEN 1 AND 100),
	CONSTRAINT "stock_batches_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
SELECT audit.attach('app.stock_batches');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_batches');
--> statement-breakpoint
CREATE TABLE "app"."stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"movement_seq" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
	"item_id" uuid NOT NULL,
	"warehouse_id" uuid,
	"location_id" uuid,
	"batch_id" uuid,
	"movement_type" text NOT NULL,
	"quantity" numeric(18, 4) NOT NULL,
	"value_npr" numeric(18, 2) NOT NULL,
	"occurred_on" date NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"source_line_id" uuid NOT NULL,
	"reverses_movement_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_movements_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_movements_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_movements_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_movements_tenant_seq_unique" UNIQUE("tenant_id", "movement_seq"),
	CONSTRAINT "stock_movements_tenant_org_source_unique" UNIQUE NULLS NOT DISTINCT("tenant_id", "organization_id", "source_type", "source_line_id", "movement_type", "location_id", "batch_id", "reverses_movement_id"),
	CONSTRAINT "stock_movements_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_movements_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_movements_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id", "location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "warehouse_id", "id"),
	CONSTRAINT "stock_movements_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "item_id", "batch_id") REFERENCES "app"."stock_batches"("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "stock_movements_reverses_fk" FOREIGN KEY ("tenant_id", "organization_id", "reverses_movement_id") REFERENCES "app"."stock_movements"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_movements_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_movements_movement_type_check" CHECK ("movement_type" in ('receipt', 'receipt_reversal', 'delivery', 'customer_return', 'vendor_return', 'issue', 'issue_reversal', 'transfer_out', 'transfer_in', 'adjustment_in', 'adjustment_out', 'revaluation')),
	CONSTRAINT "stock_movements_source_type_check" CHECK ("source_type" in ('receipt', 'delivery_order', 'stock_issue', 'stock_transfer', 'stock_return', 'stock_adjustment', 'vendor_bill')),
	CONSTRAINT "stock_movements_place_check" CHECK ((("movement_type" = 'revaluation') = ("warehouse_id" IS NULL)) AND (("warehouse_id" IS NULL) = ("location_id" IS NULL))),
	CONSTRAINT "stock_movements_quantity_check" CHECK (("movement_type" = 'revaluation') = ("quantity" = 0)),
	CONSTRAINT "stock_movements_sign_check" CHECK (("movement_type" NOT IN ('receipt', 'customer_return', 'issue_reversal', 'transfer_in', 'adjustment_in') OR "quantity" > 0) AND ("movement_type" NOT IN ('receipt_reversal', 'delivery', 'vendor_return', 'issue', 'transfer_out', 'adjustment_out') OR "quantity" < 0)),
	CONSTRAINT "stock_movements_value_sign_check" CHECK ("quantity" = 0 OR "value_npr" = 0 OR sign("value_npr") = sign("quantity")),
	CONSTRAINT "stock_movements_transfer_value_check" CHECK ("movement_type" NOT IN ('transfer_out', 'transfer_in') OR "value_npr" = 0)
);
--> statement-breakpoint
CREATE INDEX "stock_movements_tenant_org_item_seq_idx" ON "app"."stock_movements" USING btree ("tenant_id","organization_id","item_id","movement_seq");
--> statement-breakpoint
CREATE INDEX "stock_movements_tenant_org_source_idx" ON "app"."stock_movements" USING btree ("tenant_id","organization_id","source_type","source_id");
--> statement-breakpoint
CREATE INDEX "stock_movements_tenant_org_occurred_idx" ON "app"."stock_movements" USING btree ("tenant_id","organization_id","occurred_on");
--> statement-breakpoint
CREATE INDEX "stock_movements_tenant_org_location_item_idx" ON "app"."stock_movements" USING btree ("tenant_id","organization_id","location_id","item_id");
--> statement-breakpoint
SELECT audit.attach('app.stock_movements');
--> statement-breakpoint
-- A movement is a record of what happened: never rewritten or removed (as ledger_append_only in 0019).
CREATE FUNCTION "app"."stock_movements_append_only"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION '%: rows are append-only (% refused)', TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_movements_append_only';
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."stock_movements_append_only"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "stock_movements_append_only" BEFORE UPDATE OR DELETE ON "app"."stock_movements"
FOR EACH ROW EXECUTE FUNCTION "app"."stock_movements_append_only"();
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "app"."stock_movements" FROM "bos_app";
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_movements');
