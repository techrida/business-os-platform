-- 0565_vendor_credit_note_open_items (P7 unit F15): an approved vendor credit note opens a payable debit item with
-- source type vendor_credit_note. Both source-type CHECKs on open_items are dropped and added again.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."open_items" DROP CONSTRAINT "open_items_source_type_check";
--> statement-breakpoint
ALTER TABLE "app"."open_items" ADD CONSTRAINT "open_items_source_type_check" CHECK ("source_type" in ('tax_invoice', 'debit_note', 'credit_note', 'payment', 'vendor_bill', 'vendor_payment', 'vendor_debit_note', 'vendor_credit_note'));
--> statement-breakpoint
ALTER TABLE "app"."open_items" DROP CONSTRAINT "open_items_source_side_check";
--> statement-breakpoint
ALTER TABLE "app"."open_items" ADD CONSTRAINT "open_items_source_side_check" CHECK (("side" = 'receivable') = ("source_type" in ('tax_invoice', 'debit_note', 'credit_note', 'payment')));
