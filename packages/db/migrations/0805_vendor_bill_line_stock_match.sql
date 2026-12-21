-- 0805_vendor_bill_line_stock_match: a bill line that bills goods from a stock receipt is a stock line (unit S27).
-- Finance debits receipt clearing for it instead of an expense account, so its account may be empty. At approval
-- the line stores what it cleared from the receipts and how its difference split between stock and price variance.
-- Every existing row stays false / null and keeps its account, so both checks hold.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."vendor_bill_lines" ADD COLUMN "stock_matched" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."vendor_bill_lines" ADD COLUMN "grni_cleared_npr" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "app"."vendor_bill_lines" ADD COLUMN "variance_to_stock_npr" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "app"."vendor_bill_lines" ADD COLUMN "variance_to_ppv_npr" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "app"."vendor_bill_lines" ADD CONSTRAINT "vendor_bill_lines_stock_match_check" CHECK ("stock_matched" = true OR ("grni_cleared_npr" IS NULL AND "variance_to_stock_npr" IS NULL AND "variance_to_ppv_npr" IS NULL));
--> statement-breakpoint
ALTER TABLE "app"."vendor_bill_lines" ADD CONSTRAINT "vendor_bill_lines_stock_account_check" CHECK ("stock_matched" = true OR "account_id" IS NOT NULL) NOT VALID;
