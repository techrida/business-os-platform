-- 0910_order_invoice_lines_catalog_item (P7 unit C27): the catalogue item a sales order line and an invoice line came
-- from, when there is one (Supply's app.catalog_items, S20 0715). Nullable: free-text lines stay allowed. The line keeps
-- its own copy of name, unit, price, tax code, HS code and supply kind; a later change to the item never changes it.
-- Existing rows keep NULL. Adding a nullable column rewrites no row and fires no row trigger.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."sales_order_lines" ADD COLUMN "catalog_item_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."sales_order_lines" ADD CONSTRAINT "sales_order_lines_catalog_item_fk" FOREIGN KEY ("tenant_id", "catalog_item_id") REFERENCES "app"."catalog_items"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "sales_order_lines_tenant_catalog_item_idx" ON "app"."sales_order_lines" USING btree ("tenant_id", "catalog_item_id");
--> statement-breakpoint
ALTER TABLE "app"."invoice_lines" ADD COLUMN "catalog_item_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."invoice_lines" ADD CONSTRAINT "invoice_lines_catalog_item_fk" FOREIGN KEY ("tenant_id", "catalog_item_id") REFERENCES "app"."catalog_items"("tenant_id", "id");
