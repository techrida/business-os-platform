-- 0566_vendor_credit_note_link (P7 unit F15): a vendor credit note names the bill it credits, which must belong to
-- the same entity and vendor. A bill never names one.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."vendor_bills" ADD COLUMN "credits_bill_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."vendor_bills" ADD CONSTRAINT "vendor_bills_credits_bill_fk" FOREIGN KEY ("tenant_id","organization_id","vendor_id","credits_bill_id") REFERENCES "app"."vendor_bills"("tenant_id","organization_id","vendor_id","id");
--> statement-breakpoint
ALTER TABLE "app"."vendor_bills" ADD CONSTRAINT "vendor_bills_credits_bill_check" CHECK (("kind" = 'vendor_credit_note') = ("credits_bill_id" IS NOT NULL)) NOT VALID;
--> statement-breakpoint
CREATE INDEX "vendor_bills_tenant_org_credits_bill_idx" ON "app"."vendor_bills" USING btree ("tenant_id","organization_id","credits_bill_id");
