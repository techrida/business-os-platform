-- 0810_stock_returns: customer returns and returns to vendors (unit S34 creates the tables whole; S35 adds no
-- migration), their lines and serial units; the delivery view now counts goods customers sent back.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."stock_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"delivery_order_id" uuid,
	"purchase_order_id" uuid,
	"party_id" uuid NOT NULL,
	"party_kind" text NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"credit_document_id" uuid,
	"replacement_receipt_id" uuid,
	"authorised_at" timestamp with time zone,
	"authorised_by" uuid,
	"received_on" date,
	"received_at" timestamp with time zone,
	"received_by" uuid,
	"dispatched_on" date,
	"dispatched_at" timestamp with time zone,
	"dispatched_by" uuid,
	"settled_at" timestamp with time zone,
	"settled_by" uuid,
	"closed_at" timestamp with time zone,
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
	CONSTRAINT "stock_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_returns_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_returns_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_returns_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_returns_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "stock_returns_tenant_org_kind_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "kind", "fiscal_year", "number_seq"),
	CONSTRAINT "stock_returns_party_fk" FOREIGN KEY ("tenant_id", "party_id", "party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "stock_returns_delivery_order_fk" FOREIGN KEY ("tenant_id", "organization_id", "delivery_order_id") REFERENCES "app"."delivery_orders"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_returns_purchase_order_fk" FOREIGN KEY ("tenant_id", "organization_id", "purchase_order_id") REFERENCES "app"."purchase_orders"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_returns_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_returns_replacement_receipt_fk" FOREIGN KEY ("tenant_id", "organization_id", "replacement_receipt_id") REFERENCES "app"."receipts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_returns_authorised_by_fk" FOREIGN KEY ("tenant_id", "authorised_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_returns_received_by_fk" FOREIGN KEY ("tenant_id", "received_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_returns_dispatched_by_fk" FOREIGN KEY ("tenant_id", "dispatched_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_returns_settled_by_fk" FOREIGN KEY ("tenant_id", "settled_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_returns_cancelled_by_fk" FOREIGN KEY ("tenant_id", "cancelled_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_returns_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_returns_kind_check" CHECK ("kind" in ('customer', 'vendor')),
	CONSTRAINT "stock_returns_party_kind_check" CHECK ("party_kind" = "kind"),
	CONSTRAINT "stock_returns_source_check" CHECK (("kind" = 'customer') = ("delivery_order_id" IS NOT NULL) AND ("kind" = 'vendor') = ("purchase_order_id" IS NOT NULL)),
	CONSTRAINT "stock_returns_status_check" CHECK (("kind" = 'customer' AND "status" in ('draft', 'authorised', 'received', 'closed', 'cancelled')) OR ("kind" = 'vendor' AND "status" in ('draft', 'dispatched', 'settled', 'cancelled'))),
	CONSTRAINT "stock_returns_number_status_check" CHECK ("status" in ('draft', 'cancelled') OR "number" IS NOT NULL),
	CONSTRAINT "stock_returns_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL) AND ("status" <> 'cancelled' OR ("cancel_reason" IS NOT NULL AND btrim("cancel_reason") <> ''))),
	CONSTRAINT "stock_returns_reason_check" CHECK (btrim("reason") <> ''),
	CONSTRAINT "stock_returns_number_tuple_check" CHECK (("number" IS NULL) = ("number_seq" IS NULL) AND ("number" IS NULL) = ("fiscal_year" IS NULL)),
	CONSTRAINT "stock_returns_number_seq_check" CHECK ("number_seq" IS NULL OR "number_seq" >= 1),
	CONSTRAINT "stock_returns_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "stock_returns_tenant_org_kind_status_idx" ON "app"."stock_returns" USING btree ("tenant_id","organization_id","kind","status");
--> statement-breakpoint
CREATE INDEX "stock_returns_tenant_party_idx" ON "app"."stock_returns" USING btree ("tenant_id","party_id");
--> statement-breakpoint
SELECT audit.attach('app.stock_returns');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_returns');
--> statement-breakpoint
CREATE TABLE "app"."stock_return_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_return_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"delivery_order_line_id" uuid,
	"receipt_line_id" uuid,
	"item_id" uuid NOT NULL,
	"quantity" numeric(18, 4) NOT NULL,
	"value_npr" numeric(18, 2),
	"location_id" uuid,
	"batch_id" uuid,
	"disposition" text,
	"disposition_document_id" uuid,
	"disposition_at" timestamp with time zone,
	"billed_value_npr" numeric(18, 2),
	"unbilled_value_npr" numeric(18, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_return_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_return_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_return_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_return_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_return_lines_tenant_org_return_line_no_unique" UNIQUE("tenant_id", "organization_id", "stock_return_id", "line_no"),
	CONSTRAINT "stock_return_lines_return_fk" FOREIGN KEY ("tenant_id", "organization_id", "stock_return_id") REFERENCES "app"."stock_returns"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_return_lines_delivery_order_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "delivery_order_line_id") REFERENCES "app"."delivery_order_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_return_lines_receipt_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "receipt_line_id") REFERENCES "app"."receipt_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_return_lines_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_return_lines_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_return_lines_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "item_id", "batch_id") REFERENCES "app"."stock_batches"("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "stock_return_lines_source_check" CHECK (("delivery_order_line_id" IS NULL) <> ("receipt_line_id" IS NULL)),
	CONSTRAINT "stock_return_lines_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "stock_return_lines_line_no_check" CHECK ("line_no" >= 1),
	CONSTRAINT "stock_return_lines_disposition_check" CHECK ("disposition" IS NULL OR "disposition" in ('restock', 'scrap', 'return_to_vendor')),
	CONSTRAINT "stock_return_lines_disposition_done_check" CHECK ("disposition_at" IS NULL OR "disposition" IS NOT NULL),
	CONSTRAINT "stock_return_lines_split_check" CHECK (("billed_value_npr" IS NULL) = ("unbilled_value_npr" IS NULL) AND ("billed_value_npr" IS NULL OR "billed_value_npr" + "unbilled_value_npr" = "value_npr"))
);
--> statement-breakpoint
CREATE INDEX "stock_return_lines_tenant_org_do_line_idx" ON "app"."stock_return_lines" USING btree ("tenant_id","organization_id","delivery_order_line_id");
--> statement-breakpoint
CREATE INDEX "stock_return_lines_tenant_org_receipt_line_idx" ON "app"."stock_return_lines" USING btree ("tenant_id","organization_id","receipt_line_id");
--> statement-breakpoint
CREATE INDEX "stock_return_lines_tenant_org_disposition_document_idx" ON "app"."stock_return_lines" USING btree ("tenant_id","organization_id","disposition_document_id");
--> statement-breakpoint
SELECT audit.attach('app.stock_return_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_return_lines');
--> statement-breakpoint
CREATE TABLE "app"."stock_return_serials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_return_line_id" uuid NOT NULL,
	"serial_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_return_serials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_return_serials_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_return_serials_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_return_serials_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_return_serials_tenant_line_serial_unique" UNIQUE("tenant_id", "stock_return_line_id", "serial_id"),
	CONSTRAINT "stock_return_serials_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "stock_return_line_id") REFERENCES "app"."stock_return_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_return_serials_serial_fk" FOREIGN KEY ("tenant_id", "organization_id", "serial_id") REFERENCES "app"."stock_serials"("tenant_id", "organization_id", "id")
);
--> statement-breakpoint
SELECT audit.attach('app.stock_return_serials');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_return_serials');
--> statement-breakpoint
-- Same columns, names, types and order as 0760; returned_quantity now sums the lines of customer returns that were
-- received (received or closed). security_invoker: the reader's own rights and row rules apply.
CREATE OR REPLACE VIEW "app"."v_sales_order_line_delivery" WITH (security_invoker = true) AS
SELECT
	sol."tenant_id",
	sol."organization_id",
	sol."sales_order_id",
	sol."id" AS "sales_order_line_id",
	sol."quantity" AS "ordered_quantity",
	COALESCE(d."planned", 0)::numeric(18, 4) AS "planned_quantity",
	COALESCE(d."dispatched", 0)::numeric(18, 4) AS "dispatched_quantity",
	COALESCE(r."returned", 0)::numeric(18, 4) AS "returned_quantity"
FROM "app"."sales_order_lines" sol
LEFT JOIN (
	SELECT l."tenant_id", l."organization_id", l."sales_order_line_id",
		sum(l."quantity") FILTER (WHERE o."status" in ('draft', 'reserved')) AS "planned",
		sum(l."quantity") FILTER (WHERE o."status" in ('dispatched', 'delivered')) AS "dispatched"
	FROM "app"."delivery_order_lines" l
	JOIN "app"."delivery_orders" o ON o."tenant_id" = l."tenant_id" AND o."organization_id" = l."organization_id" AND o."id" = l."delivery_order_id"
	GROUP BY l."tenant_id", l."organization_id", l."sales_order_line_id"
) d ON d."tenant_id" = sol."tenant_id" AND d."organization_id" = sol."organization_id" AND d."sales_order_line_id" = sol."id"
LEFT JOIN (
	SELECT dl."tenant_id", dl."organization_id", dl."sales_order_line_id", sum(rl."quantity") AS "returned"
	FROM "app"."stock_return_lines" rl
	JOIN "app"."stock_returns" sr ON sr."tenant_id" = rl."tenant_id" AND sr."organization_id" = rl."organization_id" AND sr."id" = rl."stock_return_id"
	JOIN "app"."delivery_order_lines" dl ON dl."tenant_id" = rl."tenant_id" AND dl."organization_id" = rl."organization_id" AND dl."id" = rl."delivery_order_line_id"
	WHERE sr."kind" = 'customer' AND sr."status" in ('received', 'closed')
	GROUP BY dl."tenant_id", dl."organization_id", dl."sales_order_line_id"
) r ON r."tenant_id" = sol."tenant_id" AND r."organization_id" = sol."organization_id" AND r."sales_order_line_id" = sol."id";
