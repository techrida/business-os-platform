-- 0780_stock_reorder: reorder rules and alerts (unit S36). A rule is a minimum and a reorder quantity for one item in
-- one warehouse; an alert is open while the item's available stock there is at or below the minimum.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."stock_reorder_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"min_quantity" numeric(18, 4) NOT NULL,
	"reorder_quantity" numeric(18, 4) NOT NULL,
	"preferred_vendor_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_reorder_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_reorder_rules_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_reorder_rules_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_reorder_rules_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_reorder_rules_tenant_org_item_warehouse_unique" UNIQUE("tenant_id", "organization_id", "item_id", "warehouse_id"),
	CONSTRAINT "stock_reorder_rules_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_reorder_rules_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_reorder_rules_preferred_vendor_fk" FOREIGN KEY ("tenant_id", "preferred_vendor_id") REFERENCES "app"."vendors"("tenant_id", "id"),
	CONSTRAINT "stock_reorder_rules_min_quantity_check" CHECK ("min_quantity" >= 0),
	CONSTRAINT "stock_reorder_rules_reorder_quantity_check" CHECK ("reorder_quantity" > 0),
	CONSTRAINT "stock_reorder_rules_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
SELECT audit.attach('app.stock_reorder_rules');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_reorder_rules');
--> statement-breakpoint
CREATE TABLE "app"."stock_reorder_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"available_at_open" numeric(18, 4) NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_reason" text,
	"purchase_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_reorder_alerts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_reorder_alerts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_reorder_alerts_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_reorder_alerts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_reorder_alerts_rule_fk" FOREIGN KEY ("tenant_id", "organization_id", "rule_id") REFERENCES "app"."stock_reorder_rules"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_reorder_alerts_purchase_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "purchase_request_id") REFERENCES "app"."purchase_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_reorder_alerts_resolved_check" CHECK (("resolved_at" IS NULL) = ("resolved_reason" IS NULL) AND ("resolved_reason" IS NULL OR "resolved_reason" in ('restocked', 'rule_off')))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "stock_reorder_alerts_tenant_org_rule_open_unique" ON "app"."stock_reorder_alerts" USING btree ("tenant_id","organization_id","rule_id") WHERE "resolved_at" IS NULL;
--> statement-breakpoint
SELECT audit.attach('app.stock_reorder_alerts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_reorder_alerts');
