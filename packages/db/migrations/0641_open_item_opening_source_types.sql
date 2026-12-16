-- 0641_open_item_opening_source_types (P7 unit F33): open items may come from the opening import, as a receivable
-- (opening_receivable) or a payable (opening_payable). Keeps F15's vendor_credit_note (0565).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."open_items" DROP CONSTRAINT "open_items_source_type_check";
--> statement-breakpoint
ALTER TABLE "app"."open_items" ADD CONSTRAINT "open_items_source_type_check" CHECK ("source_type" in ('tax_invoice', 'debit_note', 'credit_note', 'payment', 'vendor_bill', 'vendor_payment', 'vendor_debit_note', 'vendor_credit_note', 'opening_receivable', 'opening_payable'));
--> statement-breakpoint
ALTER TABLE "app"."open_items" DROP CONSTRAINT "open_items_source_side_check";
--> statement-breakpoint
ALTER TABLE "app"."open_items" ADD CONSTRAINT "open_items_source_side_check" CHECK (("side" = 'receivable') = ("source_type" in ('tax_invoice', 'debit_note', 'credit_note', 'payment', 'opening_receivable')));
