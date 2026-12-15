-- 0950_invoice_lines_sales_order_line (P7 unit C32): which sales order line an itemized schedule invoice line bills.
-- A schedule invoice used to carry one lump line per tax rate (decision P13); from this unit on it carries one line
-- per sales order line, and the next schedule invoice of the order needs to know how much of each order line is
-- already invoiced. NULL on lump lines, manual invoice, proforma, credit-note and debit-note lines, and on every row
-- written before this file: an order whose live invoices hold such a row keeps the lump shape to the end.
-- Adding a nullable column rewrites no row and fires no row trigger. audit stays attached to invoice_lines (0021).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."invoice_lines" ADD COLUMN "sales_order_line_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."sales_order_lines" ADD CONSTRAINT "sales_order_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."invoice_lines" ADD CONSTRAINT "invoice_lines_sales_order_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "sales_order_line_id") REFERENCES "app"."sales_order_lines"("tenant_id", "organization_id", "id");
--> statement-breakpoint
CREATE INDEX "invoice_lines_tenant_sales_order_line_idx" ON "app"."invoice_lines" USING btree ("tenant_id", "sales_order_line_id");
