-- 0760_delivery_orders: delivery orders, their lines and the serial units chosen for them (unit S28); the
-- per-order-line delivery view; the key on sales_order_lines the lines point at; the stock_serials link to a line.
-- The stock_serials key is added NOT VALID and validated only when no existing serial names a missing line: S24
-- allowed an arbitrary delivery_order_line_id and those rows are left as they are, so history is never rewritten.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."sales_order_lines" ADD CONSTRAINT "sales_order_lines_tenant_org_so_id_unique" UNIQUE ("tenant_id", "organization_id", "sales_order_id", "id");
--> statement-breakpoint
CREATE TABLE "app"."delivery_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"sales_order_id" uuid NOT NULL,
	"customer_party_id" uuid,
	"customer_party_kind" text GENERATED ALWAYS AS ('customer') STORED,
	"project_id" uuid,
	"warehouse_id" uuid NOT NULL,
	"ship_to" jsonb NOT NULL,
	"contact_name" text,
	"contact_phone" text,
	"planned_on" date,
	"status" text DEFAULT 'draft' NOT NULL,
	"hold_state" text,
	"dispatched_on" date,
	"dispatched_at" timestamp with time zone,
	"dispatched_by" uuid,
	"carrier_note" text,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" uuid,
	"received_by_name" text,
	"ack_document_id" uuid,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	"created_by" uuid NOT NULL,
	"number" text,
	"number_seq" integer,
	"fiscal_year" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "delivery_orders_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "delivery_orders_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "delivery_orders_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "delivery_orders_tenant_org_so_id_unique" UNIQUE("tenant_id", "organization_id", "sales_order_id", "id"),
	CONSTRAINT "delivery_orders_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "delivery_orders_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "number_seq"),
	CONSTRAINT "delivery_orders_sales_order_fk" FOREIGN KEY ("tenant_id", "organization_id", "sales_order_id", "customer_party_id") REFERENCES "app"."sales_orders"("tenant_id", "organization_id", "id", "customer_party_id"),
	CONSTRAINT "delivery_orders_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "delivery_orders_customer_fk" FOREIGN KEY ("tenant_id", "customer_party_id") REFERENCES "app"."customers"("tenant_id", "id"),
	CONSTRAINT "delivery_orders_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "delivery_orders_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "delivery_orders_ack_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "ack_document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "delivery_orders_dispatched_by_fk" FOREIGN KEY ("tenant_id", "dispatched_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "delivery_orders_acknowledged_by_fk" FOREIGN KEY ("tenant_id", "acknowledged_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "delivery_orders_cancelled_by_fk" FOREIGN KEY ("tenant_id", "cancelled_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "delivery_orders_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "delivery_orders_customer_check" CHECK ("customer_party_id" IS NOT NULL),
	CONSTRAINT "delivery_orders_status_check" CHECK ("status" in ('draft', 'reserved', 'dispatched', 'delivered', 'cancelled')),
	CONSTRAINT "delivery_orders_hold_state_check" CHECK ("hold_state" IS NULL OR "hold_state" in ('advance_paid', 'override', 'no_advance', 'credit_terms')),
	CONSTRAINT "delivery_orders_number_status_check" CHECK ("status" in ('draft', 'cancelled') OR "number" IS NOT NULL),
	CONSTRAINT "delivery_orders_dispatched_check" CHECK (("status" in ('dispatched', 'delivered')) = ("dispatched_at" IS NOT NULL) AND ("dispatched_at" IS NULL) = ("dispatched_by" IS NULL) AND ("dispatched_at" IS NULL) = ("dispatched_on" IS NULL)),
	CONSTRAINT "delivery_orders_delivered_check" CHECK (("status" = 'delivered') = ("acknowledged_at" IS NOT NULL)),
	CONSTRAINT "delivery_orders_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL) AND ("status" <> 'cancelled' OR ("cancel_reason" IS NOT NULL AND btrim("cancel_reason") <> ''))),
	CONSTRAINT "delivery_orders_number_tuple_check" CHECK (("number" IS NULL) = ("number_seq" IS NULL) AND ("number" IS NULL) = ("fiscal_year" IS NULL)),
	CONSTRAINT "delivery_orders_number_seq_check" CHECK ("number_seq" IS NULL OR "number_seq" >= 1),
	CONSTRAINT "delivery_orders_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "delivery_orders_tenant_customer_party_idx" ON "app"."delivery_orders" USING btree ("tenant_id","customer_party_id");
--> statement-breakpoint
CREATE INDEX "delivery_orders_tenant_org_status_idx" ON "app"."delivery_orders" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
SELECT audit.attach('app.delivery_orders');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.delivery_orders');
--> statement-breakpoint
CREATE TABLE "app"."delivery_order_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"delivery_order_id" uuid NOT NULL,
	"sales_order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"sales_order_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" numeric(18, 4) NOT NULL,
	"location_id" uuid,
	"batch_id" uuid,
	"cost_npr" numeric(18, 2),
	"warranty_months" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_order_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "delivery_order_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "delivery_order_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "delivery_order_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "delivery_order_lines_tenant_org_do_id_unique" UNIQUE("tenant_id", "organization_id", "delivery_order_id", "id"),
	CONSTRAINT "delivery_order_lines_tenant_org_do_line_no_unique" UNIQUE("tenant_id", "organization_id", "delivery_order_id", "line_no"),
	CONSTRAINT "delivery_order_lines_delivery_order_fk" FOREIGN KEY ("tenant_id", "organization_id", "sales_order_id", "delivery_order_id") REFERENCES "app"."delivery_orders"("tenant_id", "organization_id", "sales_order_id", "id"),
	CONSTRAINT "delivery_order_lines_sales_order_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "sales_order_id", "sales_order_line_id") REFERENCES "app"."sales_order_lines"("tenant_id", "organization_id", "sales_order_id", "id"),
	CONSTRAINT "delivery_order_lines_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "delivery_order_lines_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "delivery_order_lines_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "item_id", "batch_id") REFERENCES "app"."stock_batches"("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "delivery_order_lines_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "delivery_order_lines_line_no_check" CHECK ("line_no" >= 1),
	CONSTRAINT "delivery_order_lines_cost_check" CHECK ("cost_npr" IS NULL OR "cost_npr" >= 0)
);
--> statement-breakpoint
CREATE INDEX "delivery_order_lines_tenant_org_so_line_idx" ON "app"."delivery_order_lines" USING btree ("tenant_id","organization_id","sales_order_line_id");
--> statement-breakpoint
SELECT audit.attach('app.delivery_order_lines');
--> statement-breakpoint
CREATE FUNCTION "app"."delivery_order_lines_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_ordered numeric;
	v_taken numeric;
BEGIN
	SELECT l."quantity" INTO v_ordered FROM "app"."sales_order_lines" l
	 WHERE l."tenant_id" = NEW."tenant_id" AND l."organization_id" = NEW."organization_id"
	   AND l."id" = NEW."sales_order_line_id"
	 FOR NO KEY UPDATE;
	SELECT coalesce(sum(l."quantity"), 0) INTO v_taken
	  FROM "app"."delivery_order_lines" l
	  JOIN "app"."delivery_orders" o
	    ON o."tenant_id" = l."tenant_id" AND o."organization_id" = l."organization_id"
	   AND o."id" = l."delivery_order_id"
	 WHERE l."tenant_id" = NEW."tenant_id" AND l."organization_id" = NEW."organization_id"
	   AND l."sales_order_line_id" = NEW."sales_order_line_id"
	   AND l."id" <> NEW."id" AND o."status" <> 'cancelled';
	IF v_taken + NEW."quantity" > v_ordered THEN
		RAISE EXCEPTION '%: delivering % on order line % takes the planned total to %, above the % ordered', TG_TABLE_NAME, NEW."quantity", NEW."sales_order_line_id", v_taken + NEW."quantity", v_ordered
			USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_order_lines_over_delivery';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."delivery_order_lines_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_order_lines_guard" BEFORE INSERT OR UPDATE ON "app"."delivery_order_lines"
FOR EACH ROW EXECUTE FUNCTION "app"."delivery_order_lines_guard"();
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.delivery_order_lines');
--> statement-breakpoint
CREATE TABLE "app"."delivery_order_serials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"delivery_order_line_id" uuid NOT NULL,
	"serial_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_order_serials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "delivery_order_serials_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "delivery_order_serials_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "delivery_order_serials_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "delivery_order_serials_tenant_line_serial_unique" UNIQUE("tenant_id", "delivery_order_line_id", "serial_id"),
	CONSTRAINT "delivery_order_serials_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "delivery_order_line_id") REFERENCES "app"."delivery_order_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "delivery_order_serials_serial_fk" FOREIGN KEY ("tenant_id", "organization_id", "serial_id") REFERENCES "app"."stock_serials"("tenant_id", "organization_id", "id")
);
--> statement-breakpoint
SELECT audit.attach('app.delivery_order_serials');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.delivery_order_serials');
--> statement-breakpoint
ALTER TABLE "app"."stock_serials" ADD CONSTRAINT "stock_serials_delivery_order_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "delivery_order_line_id") REFERENCES "app"."delivery_order_lines"("tenant_id", "organization_id", "id") NOT VALID;
--> statement-breakpoint
DO $$
DECLARE
	v_dangling bigint;
BEGIN
	SELECT count(*) INTO v_dangling
	  FROM "app"."stock_serials" s
	 WHERE s."delivery_order_line_id" IS NOT NULL
	   AND NOT EXISTS (
		SELECT 1 FROM "app"."delivery_order_lines" l
		 WHERE l."tenant_id" = s."tenant_id" AND l."organization_id" = s."organization_id"
		   AND l."id" = s."delivery_order_line_id"
	   );
	IF v_dangling = 0 THEN
		ALTER TABLE "app"."stock_serials" VALIDATE CONSTRAINT "stock_serials_delivery_order_line_fk";
	ELSE
		RAISE NOTICE 'stock_serials_delivery_order_line_fk left NOT VALID: % serial(s) name a delivery order line that does not exist', v_dangling;
	END IF;
END
$$;
--> statement-breakpoint
-- Per sales order line: ordered, planned (draft or reserved), dispatched (dispatched or delivered). returned stays 0
-- until S34 replaces this view in 0810. security_invoker: the reader's own rights and row rules apply.
CREATE VIEW "app"."v_sales_order_line_delivery" WITH (security_invoker = true) AS
SELECT
	sol."tenant_id",
	sol."organization_id",
	sol."sales_order_id",
	sol."id" AS "sales_order_line_id",
	sol."quantity" AS "ordered_quantity",
	COALESCE(d."planned", 0)::numeric(18, 4) AS "planned_quantity",
	COALESCE(d."dispatched", 0)::numeric(18, 4) AS "dispatched_quantity",
	0::numeric(18, 4) AS "returned_quantity"
FROM "app"."sales_order_lines" sol
LEFT JOIN (
	SELECT l."tenant_id", l."organization_id", l."sales_order_line_id",
		sum(l."quantity") FILTER (WHERE o."status" in ('draft', 'reserved')) AS "planned",
		sum(l."quantity") FILTER (WHERE o."status" in ('dispatched', 'delivered')) AS "dispatched"
	FROM "app"."delivery_order_lines" l
	JOIN "app"."delivery_orders" o ON o."tenant_id" = l."tenant_id" AND o."organization_id" = l."organization_id" AND o."id" = l."delivery_order_id"
	GROUP BY l."tenant_id", l."organization_id", l."sales_order_line_id"
) d ON d."tenant_id" = sol."tenant_id" AND d."organization_id" = sol."organization_id" AND d."sales_order_line_id" = sol."id";
