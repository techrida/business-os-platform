-- 0885_invoice_holds: a dispute or an on-hold flag on an issued invoice (unit C24, US-310). Finance or an Accountant
-- opens it with a reason, and for a dispute optionally the amount in dispute, and resolves it with a note. One open
-- hold per invoice. A separate table because an issued invoice row is frozen by invoices_guard (0021): opening or
-- resolving a hold never changes the invoice row. Reminders (C25) skip an invoice with an open hold, the aging marks
-- it, and the customer portal shows "Under review" without the reason.
--   * status: open -> resolved. resolved_by, resolved_at and resolution are set together, and only when resolved.
--   * amount_disputed: optional and above zero; the service also refuses more than the invoice still owes.
-- Entity-owned (tenant_id + organization_id), composite keys, audited, tenant row rule from day one. Starts empty.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."invoice_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"amount_disputed" numeric(18, 2),
	"status" text DEFAULT 'open' NOT NULL,
	"opened_by" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_holds_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "invoice_holds_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "invoice_holds_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "invoice_holds_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "invoice_holds_invoice_fk" FOREIGN KEY ("tenant_id", "organization_id", "invoice_id") REFERENCES "app"."invoices"("tenant_id", "organization_id", "id"),
	CONSTRAINT "invoice_holds_opened_by_fk" FOREIGN KEY ("tenant_id", "opened_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "invoice_holds_resolved_by_fk" FOREIGN KEY ("tenant_id", "resolved_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "invoice_holds_kind_check" CHECK ("kind" IN ('dispute', 'on_hold')),
	CONSTRAINT "invoice_holds_reason_check" CHECK (btrim("reason") <> '' AND length("reason") <= 1000),
	CONSTRAINT "invoice_holds_amount_disputed_check" CHECK ("amount_disputed" IS NULL OR "amount_disputed" > 0),
	CONSTRAINT "invoice_holds_status_check" CHECK ("status" IN ('open', 'resolved')),
	CONSTRAINT "invoice_holds_resolution_check" CHECK ("resolution" IS NULL OR length("resolution") BETWEEN 1 AND 1000),
	CONSTRAINT "invoice_holds_resolved_check" CHECK (("status" = 'resolved') = ("resolved_by" IS NOT NULL AND "resolved_at" IS NOT NULL AND "resolution" IS NOT NULL)),
	CONSTRAINT "invoice_holds_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_holds_one_open_idx" ON "app"."invoice_holds" USING btree ("tenant_id", "organization_id", "invoice_id") WHERE "status" = 'open';
--> statement-breakpoint
CREATE INDEX "invoice_holds_tenant_org_invoice_idx" ON "app"."invoice_holds" USING btree ("tenant_id", "organization_id", "invoice_id");
--> statement-breakpoint
SELECT audit.attach('app.invoice_holds');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.invoice_holds');
