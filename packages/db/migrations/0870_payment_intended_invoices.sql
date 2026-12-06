-- 0870_payment_intended_invoices: the invoices a customer says a payment is for (C18, US-305). A hint shown to
-- Finance on the allocate panel, never an allocation: Finance still decides what the verified payment settles.
--   * Written once, in the payment submit transaction, after the ids were checked against the customer's open
--     invoices in the payment's entity and currency. Never updated or deleted by the app.
--   * payment_intended_invoices_tenant_org_payment_invoice_unique: an invoice is named at most once per payment.
--   * payment_intended_invoices_tenant_org_invoice_idx: the lookup from an invoice to the payments that name it.
-- Entity-owned (tenant_id + organization_id), composite FKs, audited, tenant row rule. No data: the table starts
-- empty.
--
-- Runs as bos_owner, split at the breakpoint comments. No GRANT: 0008's default privileges cover new tables.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."payment_intended_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_intended_invoices_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "payment_intended_invoices_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payment_intended_invoices_tenant_org_payment_invoice_unique" UNIQUE("tenant_id", "organization_id", "payment_id", "invoice_id"),
	CONSTRAINT "payment_intended_invoices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payment_intended_invoices_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payment_intended_invoices_payment_fk" FOREIGN KEY ("tenant_id", "organization_id", "payment_id") REFERENCES "app"."payments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payment_intended_invoices_invoice_fk" FOREIGN KEY ("tenant_id", "organization_id", "invoice_id") REFERENCES "app"."invoices"("tenant_id", "organization_id", "id")
);
--> statement-breakpoint
CREATE INDEX "payment_intended_invoices_tenant_org_invoice_idx" ON "app"."payment_intended_invoices" USING btree ("tenant_id", "organization_id", "invoice_id");
--> statement-breakpoint
SELECT audit.attach('app.payment_intended_invoices');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payment_intended_invoices');
