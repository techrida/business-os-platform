-- 0730_purchase_order_terms: terms and conditions of a purchase order, and the link from an order raised by
-- "cancel and recreate" to the order it replaces (unit S04). Both nullable; existing rows stay null. terms_text is
-- copied into each version's snapshot by the service; the version table itself does not change.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."purchase_orders" ADD COLUMN "terms_text" text;
--> statement-breakpoint
ALTER TABLE "app"."purchase_orders" ADD COLUMN "replaces_po_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."purchase_orders" ADD CONSTRAINT "purchase_orders_terms_text_check" CHECK ("terms_text" IS NULL OR length("terms_text") <= 10000);
--> statement-breakpoint
ALTER TABLE "app"."purchase_orders" ADD CONSTRAINT "purchase_orders_replaces_po_check" CHECK ("replaces_po_id" IS NULL OR "replaces_po_id" <> "id");
--> statement-breakpoint
ALTER TABLE "app"."purchase_orders" ADD CONSTRAINT "purchase_orders_replaces_po_fk" FOREIGN KEY ("tenant_id", "organization_id", "replaces_po_id") REFERENCES "app"."purchase_orders"("tenant_id", "organization_id", "id");
--> statement-breakpoint
CREATE INDEX "purchase_orders_tenant_org_replaces_po_idx" ON "app"."purchase_orders" USING btree ("tenant_id", "organization_id", "replaces_po_id");
