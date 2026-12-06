-- 0740_rfq_quote_exemption: what the quote-count rule applied to a recommendation (unit S06). min_quotes_applied is
-- the minimum in force (1 when the three-quote exemption applied), quote_exemption_npr the exemption amount when it
-- let fewer quotations through, emergency_vendor_rationale why this vendor was chosen for an emergency request.
-- Nullable, no backfill: existing RFQs keep null. No row is updated, so no audit row is written. The audit trigger
-- is attached again with emergency_vendor_rationale redacted, so the free text never reaches the audit trail.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."rfqs" ADD COLUMN "min_quotes_applied" integer;
--> statement-breakpoint
ALTER TABLE "app"."rfqs" ADD COLUMN "quote_exemption_npr" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "app"."rfqs" ADD COLUMN "emergency_vendor_rationale" text;
--> statement-breakpoint
ALTER TABLE "app"."rfqs" ADD CONSTRAINT "rfqs_min_quotes_applied_check" CHECK ("min_quotes_applied" IS NULL OR "min_quotes_applied" >= 0);
--> statement-breakpoint
ALTER TABLE "app"."rfqs" ADD CONSTRAINT "rfqs_quote_exemption_npr_check" CHECK ("quote_exemption_npr" IS NULL OR "quote_exemption_npr" >= 0);
--> statement-breakpoint
ALTER TABLE "app"."rfqs" ADD CONSTRAINT "rfqs_emergency_vendor_rationale_check" CHECK ("emergency_vendor_rationale" IS NULL OR (btrim("emergency_vendor_rationale") <> '' AND length("emergency_vendor_rationale") <= 2000));
--> statement-breakpoint
SELECT audit.attach('app.rfqs', ARRAY['emergency_vendor_rationale']);
