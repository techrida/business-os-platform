-- 0540_document_tax_period (P7 unit F05): every document that carries VAT stores its approved tax period, separate
-- from the document date and the ledger date. tax_period_date is an AD day inside the BS month whose VAT return counts
-- the document. Existing rows get their document date, so today's registers do not change. invoices_guard keeps an
-- issued invoice immutable, so it is switched off for the one backfill statement and switched on again at once.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."invoices" ADD COLUMN "tax_period_date" date;
--> statement-breakpoint
ALTER TABLE "app"."vendor_bills" ADD COLUMN "tax_period_date" date;
--> statement-breakpoint
CREATE INDEX "invoices_tenant_org_tax_period_idx" ON "app"."invoices" USING btree ("tenant_id","organization_id","tax_period_date");
--> statement-breakpoint
CREATE INDEX "vendor_bills_tenant_org_tax_period_idx" ON "app"."vendor_bills" USING btree ("tenant_id","organization_id","tax_period_date");
--> statement-breakpoint
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0540', true),
	set_config('bos.correlation_id', 'migration-0540:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
SET CONSTRAINTS app.invoices_notes IMMEDIATE;
--> statement-breakpoint
ALTER TABLE "app"."invoices" DISABLE TRIGGER "invoices_guard";
--> statement-breakpoint
UPDATE "app"."invoices" SET "tax_period_date" = "issue_date"
WHERE "issue_date" IS NOT NULL AND "kind" in ('tax_invoice', 'debit_note', 'credit_note') AND "status" = 'issued';
--> statement-breakpoint
ALTER TABLE "app"."invoices" ENABLE TRIGGER "invoices_guard";
--> statement-breakpoint
SET CONSTRAINTS app.invoices_notes DEFERRED;
--> statement-breakpoint
UPDATE "app"."vendor_bills" SET "tax_period_date" = "invoice_date"
WHERE "status" in ('approved', 'partially_paid', 'paid', 'voided');
