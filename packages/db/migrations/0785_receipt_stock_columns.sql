-- 0785_receipt_stock_columns: a goods receipt names its warehouse, and each receipt line its location, the NPR value
-- it brought into stock and whether it posted stock (unit S26). Every existing row stays null / false: a receipt
-- confirmed before this unit posted no stock and never will (LD-11).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."receipts" ADD COLUMN "warehouse_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."receipts" ADD CONSTRAINT "receipts_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."receipt_lines" ADD COLUMN "location_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."receipt_lines" ADD COLUMN "stock_value_npr" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "app"."receipt_lines" ADD COLUMN "stock_posted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."receipt_lines" ADD CONSTRAINT "receipt_lines_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."receipt_lines" ADD CONSTRAINT "receipt_lines_stock_posted_check" CHECK ("stock_posted" = false OR ("location_id" IS NOT NULL AND "stock_value_npr" IS NOT NULL));
