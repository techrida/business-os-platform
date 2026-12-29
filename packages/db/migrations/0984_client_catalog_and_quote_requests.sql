-- 0984_client_catalog_and_quote_requests: which catalogue items each client may see in the portal, and the
-- quote requests (RFQs) a customer submits before staff prepare a quotation.
--
--   * client_catalog_settings: one row per customer that has ever used a custom list; use_custom_items switches
--     that customer to its own list. A customer with no row uses the organisation default.
--   * client_catalog_items: the visible catalogue items. customer_id NULL is the organisation default (shared by
--     every client); a non-null customer_id is that client's own list. Empty tables mean every item is hidden
--     from clients until staff pick one.
--   * quote_requests: a customer's request for a quotation, numbered per acting entity (RQ series). status is
--     requested, converted (linked to the quotation it became) or dismissed.
--   * quote_request_lines: the requested items in order. catalog_item_id names a catalog item and unit_price is
--     the server's snapshot of its active price (NULL when none); a custom item has no catalog_item_id and no
--     unit_price. Rows of a request are deleted with it.
--
-- Entity-owned (quote_requests) and tenant-level (client catalog, lines), each with the tenant rule and audit.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."client_catalog_settings" (
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"use_custom_items" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	PRIMARY KEY ("tenant_id", "customer_id"),
	CONSTRAINT "client_catalog_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "client_catalog_settings_customer_fk" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "app"."customers"("tenant_id", "id") ON DELETE CASCADE,
	CONSTRAINT "client_catalog_settings_updated_by_fk" FOREIGN KEY ("tenant_id", "updated_by") REFERENCES "app"."users"("tenant_id", "id")
);
--> statement-breakpoint
CREATE TABLE "app"."client_catalog_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid,
	"catalog_item_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "client_catalog_items_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "client_catalog_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "client_catalog_items_customer_fk" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "app"."customers"("tenant_id", "id") ON DELETE CASCADE,
	CONSTRAINT "client_catalog_items_catalog_item_fk" FOREIGN KEY ("tenant_id", "catalog_item_id") REFERENCES "app"."catalog_items"("tenant_id", "id") ON DELETE CASCADE,
	CONSTRAINT "client_catalog_items_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "client_catalog_items_org_default_unique" ON "app"."client_catalog_items" USING btree ("tenant_id", "catalog_item_id") WHERE "customer_id" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "client_catalog_items_customer_unique" ON "app"."client_catalog_items" USING btree ("tenant_id", "customer_id", "catalog_item_id") WHERE "customer_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "client_catalog_items_tenant_customer_idx" ON "app"."client_catalog_items" USING btree ("tenant_id", "customer_id");
--> statement-breakpoint
CREATE TABLE "app"."quote_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"request_number" text NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"notes" text,
	"currency_code" text DEFAULT 'NPR' NOT NULL,
	"converted_quotation_id" uuid,
	"requested_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_requests_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "quote_requests_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "quote_requests_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "request_number"),
	CONSTRAINT "quote_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "quote_requests_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "quote_requests_customer_fk" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "app"."customers"("tenant_id", "id"),
	CONSTRAINT "quote_requests_converted_quotation_fk" FOREIGN KEY ("tenant_id", "organization_id", "converted_quotation_id") REFERENCES "app"."quotations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "quote_requests_requested_by_fk" FOREIGN KEY ("tenant_id", "requested_by_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "quote_requests_status_check" CHECK ("status" IN ('requested', 'converted', 'dismissed')),
	CONSTRAINT "quote_requests_currency_code_check" CHECK ("currency_code" IN ('NPR', 'INR', 'USD')),
	CONSTRAINT "quote_requests_converted_check" CHECK (("status" = 'converted') = ("converted_quotation_id" IS NOT NULL)),
	CONSTRAINT "quote_requests_request_number_check" CHECK (length(btrim("request_number")) BETWEEN 1 AND 40),
	CONSTRAINT "quote_requests_notes_check" CHECK ("notes" IS NULL OR length("notes") <= 4000)
);
--> statement-breakpoint
CREATE INDEX "quote_requests_tenant_org_status_created_idx" ON "app"."quote_requests" USING btree ("tenant_id", "organization_id", "status", "created_at");
--> statement-breakpoint
CREATE INDEX "quote_requests_tenant_org_customer_idx" ON "app"."quote_requests" USING btree ("tenant_id", "organization_id", "customer_id");
--> statement-breakpoint
CREATE INDEX "quote_requests_tenant_org_created_idx" ON "app"."quote_requests" USING btree ("tenant_id", "organization_id", "created_at");
--> statement-breakpoint
CREATE TABLE "app"."quote_request_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"quote_request_id" uuid NOT NULL,
	"line_order" integer NOT NULL,
	"catalog_item_id" uuid,
	"item_name" text NOT NULL,
	"quantity" numeric(18, 4) NOT NULL,
	"unit_price" numeric(18, 2),
	"notes" text,
	CONSTRAINT "quote_request_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "quote_request_lines_tenant_request_order_unique" UNIQUE("tenant_id", "quote_request_id", "line_order"),
	CONSTRAINT "quote_request_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "quote_request_lines_request_fk" FOREIGN KEY ("tenant_id", "quote_request_id") REFERENCES "app"."quote_requests"("tenant_id", "id") ON DELETE CASCADE,
	CONSTRAINT "quote_request_lines_catalog_item_fk" FOREIGN KEY ("tenant_id", "catalog_item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "quote_request_lines_line_order_check" CHECK ("line_order" >= 1),
	CONSTRAINT "quote_request_lines_item_name_check" CHECK (length(btrim("item_name")) BETWEEN 1 AND 500),
	CONSTRAINT "quote_request_lines_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "quote_request_lines_unit_price_check" CHECK ("unit_price" IS NULL OR "unit_price" >= 0),
	CONSTRAINT "quote_request_lines_custom_price_check" CHECK ("catalog_item_id" IS NOT NULL OR "unit_price" IS NULL),
	CONSTRAINT "quote_request_lines_notes_check" CHECK ("notes" IS NULL OR length("notes") <= 1000)
);
--> statement-breakpoint
SELECT audit.attach('app.client_catalog_settings');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.client_catalog_settings');
--> statement-breakpoint
SELECT audit.attach('app.client_catalog_items');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.client_catalog_items');
--> statement-breakpoint
SELECT audit.attach('app.quote_requests');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.quote_requests');
--> statement-breakpoint
SELECT audit.attach('app.quote_request_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.quote_request_lines');
