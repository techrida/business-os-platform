-- 0755_procurement_line_items: a purchase request line and a purchase order line may name a catalogue item
-- (unit S25). Both columns are nullable; every existing line stays null (free text). Vendor quotation lines get no
-- column: they reach the item through their request line.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."purchase_request_lines" ADD COLUMN "item_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."purchase_request_lines" ADD CONSTRAINT "purchase_request_lines_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "purchase_request_lines_tenant_org_item_idx" ON "app"."purchase_request_lines" USING btree ("tenant_id", "organization_id", "item_id");
--> statement-breakpoint
ALTER TABLE "app"."purchase_order_lines" ADD COLUMN "item_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "purchase_order_lines_tenant_org_item_idx" ON "app"."purchase_order_lines" USING btree ("tenant_id", "organization_id", "item_id");
