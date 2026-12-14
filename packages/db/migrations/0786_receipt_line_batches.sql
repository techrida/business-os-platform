-- 0786_receipt_line_batches: the batches a goods receipt line took in, with quantity and expiry
-- (unit S26). The batch rows of one line add up to its quantity (checked by the receipts service).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."receipt_line_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"receipt_line_id" uuid NOT NULL,
	"batch_no" text NOT NULL,
	"quantity" numeric(18, 4) NOT NULL,
	"expiry_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipt_line_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "receipt_line_batches_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "receipt_line_batches_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "receipt_line_batches_tenant_line_batch_unique" UNIQUE("tenant_id", "receipt_line_id", "batch_no"),
	CONSTRAINT "receipt_line_batches_receipt_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "receipt_line_id") REFERENCES "app"."receipt_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "receipt_line_batches_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "receipt_line_batches_batch_no_check" CHECK ("batch_no" = btrim("batch_no") AND length("batch_no") BETWEEN 1 AND 100)
);
--> statement-breakpoint
SELECT audit.attach('app.receipt_line_batches');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.receipt_line_batches');
