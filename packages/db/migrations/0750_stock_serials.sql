-- 0750_stock_serials: the serial register (unit S24). One stock_serials row per physical unit for life; an
-- append-only history of its states; and the append-only link between stock movements and the units they moved.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."stock_serials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"serial_no" text NOT NULL,
	"status" text NOT NULL,
	"warehouse_id" uuid,
	"location_id" uuid,
	"batch_id" uuid,
	"cost_npr" numeric(18, 2) NOT NULL,
	"receipt_line_id" uuid,
	"vendor_id" uuid,
	"vendor_warranty_until" date,
	"customer_party_id" uuid,
	"customer_party_kind" text GENERATED ALWAYS AS ('customer') STORED,
	"sales_order_id" uuid,
	"project_id" uuid,
	"delivery_order_line_id" uuid,
	"customer_warranty_until" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_serials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_serials_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_serials_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_serials_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_serials_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_serials_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id", "location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "warehouse_id", "id"),
	CONSTRAINT "stock_serials_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "item_id", "batch_id") REFERENCES "app"."stock_batches"("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "stock_serials_receipt_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "receipt_line_id") REFERENCES "app"."receipt_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_serials_vendor_fk" FOREIGN KEY ("tenant_id", "vendor_id") REFERENCES "app"."vendors"("tenant_id", "id"),
	CONSTRAINT "stock_serials_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "stock_serials_sales_order_fk" FOREIGN KEY ("tenant_id", "organization_id", "sales_order_id") REFERENCES "app"."sales_orders"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_serials_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_serials_status_check" CHECK ("status" in ('in_stock', 'reserved', 'delivered', 'issued', 'quarantine', 'scrapped', 'returned_to_vendor', 'removed')),
	CONSTRAINT "stock_serials_location_check" CHECK ((("status" in ('in_stock', 'reserved', 'quarantine')) = ("location_id" IS NOT NULL)) AND (("warehouse_id" IS NULL) = ("location_id" IS NULL))),
	CONSTRAINT "stock_serials_cost_check" CHECK ("cost_npr" >= 0),
	CONSTRAINT "stock_serials_serial_no_check" CHECK ("serial_no" = btrim("serial_no") AND length("serial_no") BETWEEN 1 AND 100),
	CONSTRAINT "stock_serials_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "stock_serials_tenant_org_item_serial_unique" ON "app"."stock_serials" USING btree ("tenant_id","organization_id","item_id",lower("serial_no"));
--> statement-breakpoint
CREATE INDEX "stock_serials_tenant_customer_party_idx" ON "app"."stock_serials" USING btree ("tenant_id","customer_party_id");
--> statement-breakpoint
CREATE INDEX "stock_serials_tenant_org_status_idx" ON "app"."stock_serials" USING btree ("tenant_id","organization_id","item_id","status");
--> statement-breakpoint
CREATE INDEX "stock_serials_tenant_org_location_idx" ON "app"."stock_serials" USING btree ("tenant_id","organization_id","location_id");
--> statement-breakpoint
SELECT audit.attach('app.stock_serials');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_serials');
--> statement-breakpoint
CREATE TABLE "app"."stock_serial_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"serial_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"movement_id" uuid,
	"document_type" text NOT NULL,
	"document_id" uuid NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_by" uuid NOT NULL,
	CONSTRAINT "stock_serial_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_serial_events_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_serial_events_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_serial_events_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_serial_events_serial_fk" FOREIGN KEY ("tenant_id", "organization_id", "serial_id") REFERENCES "app"."stock_serials"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_serial_events_movement_fk" FOREIGN KEY ("tenant_id", "organization_id", "movement_id") REFERENCES "app"."stock_movements"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_serial_events_changed_by_fk" FOREIGN KEY ("tenant_id", "changed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_serial_events_from_status_check" CHECK ("from_status" IS NULL OR "from_status" in ('in_stock', 'reserved', 'delivered', 'issued', 'quarantine', 'scrapped', 'returned_to_vendor', 'removed')),
	CONSTRAINT "stock_serial_events_to_status_check" CHECK ("to_status" in ('in_stock', 'reserved', 'delivered', 'issued', 'quarantine', 'scrapped', 'returned_to_vendor', 'removed')),
	CONSTRAINT "stock_serial_events_document_type_check" CHECK ("document_type" in ('receipt', 'delivery_order', 'stock_issue', 'stock_transfer', 'stock_return', 'stock_adjustment'))
);
--> statement-breakpoint
CREATE INDEX "stock_serial_events_tenant_org_serial_idx" ON "app"."stock_serial_events" USING btree ("tenant_id","organization_id","serial_id","changed_at");
--> statement-breakpoint
SELECT audit.attach('app.stock_serial_events');
--> statement-breakpoint
CREATE FUNCTION "app"."stock_serial_events_append_only"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION '%: rows are append-only (% refused)', TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_serial_events_append_only';
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."stock_serial_events_append_only"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "stock_serial_events_append_only" BEFORE UPDATE OR DELETE ON "app"."stock_serial_events"
FOR EACH ROW EXECUTE FUNCTION "app"."stock_serial_events_append_only"();
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "app"."stock_serial_events" FROM "bos_app";
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_serial_events');
--> statement-breakpoint
CREATE TABLE "app"."stock_movement_serials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"movement_id" uuid NOT NULL,
	"serial_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movement_serials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_movement_serials_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_movement_serials_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_movement_serials_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_movement_serials_tenant_movement_serial_unique" UNIQUE("tenant_id", "movement_id", "serial_id"),
	CONSTRAINT "stock_movement_serials_movement_fk" FOREIGN KEY ("tenant_id", "organization_id", "movement_id") REFERENCES "app"."stock_movements"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_movement_serials_serial_fk" FOREIGN KEY ("tenant_id", "organization_id", "serial_id") REFERENCES "app"."stock_serials"("tenant_id", "organization_id", "id")
);
--> statement-breakpoint
CREATE INDEX "stock_movement_serials_tenant_org_serial_idx" ON "app"."stock_movement_serials" USING btree ("tenant_id","organization_id","serial_id");
--> statement-breakpoint
SELECT audit.attach('app.stock_movement_serials');
--> statement-breakpoint
CREATE FUNCTION "app"."stock_movement_serials_append_only"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION '%: rows are append-only (% refused)', TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_movement_serials_append_only';
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."stock_movement_serials_append_only"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "stock_movement_serials_append_only" BEFORE UPDATE OR DELETE ON "app"."stock_movement_serials"
FOR EACH ROW EXECUTE FUNCTION "app"."stock_movement_serials_append_only"();
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "app"."stock_movement_serials" FROM "bos_app";
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_movement_serials');
