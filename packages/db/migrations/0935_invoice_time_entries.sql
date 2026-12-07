-- 0935_invoice_time_entries (P7 unit C23): the approved time entries a T&M invoice bills, one row per entry, tied to
-- the invoice line it is part of. An unreleased row bills the entry: the partial unique index lets an entry be on one
-- live invoice only. A discarded draft or a full credit note releases its rows; the entry can then be billed again.
-- amount is round(hours * rate, 2) per entry; the line's amount is the sum of its rows. No cost figure is stored.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."invoice_time_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"invoice_line_id" uuid NOT NULL,
	"timesheet_entry_id" uuid NOT NULL,
	"person_name" text NOT NULL,
	"hours" numeric(5, 2) NOT NULL,
	"rate" numeric(18, 6) NOT NULL,
	"rate_source" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"released_at" timestamp with time zone,
	"release_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_time_entries_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "invoice_time_entries_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "invoice_time_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "invoice_time_entries_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "invoice_time_entries_invoice_fk" FOREIGN KEY ("tenant_id", "organization_id", "invoice_id") REFERENCES "app"."invoices"("tenant_id", "organization_id", "id"),
	CONSTRAINT "invoice_time_entries_invoice_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "invoice_line_id") REFERENCES "app"."invoice_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "invoice_time_entries_timesheet_entry_fk" FOREIGN KEY ("tenant_id", "organization_id", "timesheet_entry_id") REFERENCES "app"."timesheet_entries"("tenant_id", "organization_id", "id"),
	CONSTRAINT "invoice_time_entries_person_name_check" CHECK (length(btrim("person_name")) > 0),
	CONSTRAINT "invoice_time_entries_hours_check" CHECK ("hours" > 0),
	CONSTRAINT "invoice_time_entries_rate_check" CHECK ("rate" > 0),
	CONSTRAINT "invoice_time_entries_rate_source_check" CHECK ("rate_source" in ('project_rate', 'rate_card')),
	CONSTRAINT "invoice_time_entries_amount_check" CHECK ("amount" = round("hours" * "rate", 2)),
	CONSTRAINT "invoice_time_entries_release_reason_check" CHECK ("release_reason" in ('draft_discarded', 'full_credit_note')),
	CONSTRAINT "invoice_time_entries_released_check" CHECK (("released_at" IS NULL) = ("release_reason" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_time_entries_one_live_idx" ON "app"."invoice_time_entries" USING btree ("tenant_id", "organization_id", "timesheet_entry_id") WHERE "released_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "invoice_time_entries_tenant_org_invoice_idx" ON "app"."invoice_time_entries" USING btree ("tenant_id", "organization_id", "invoice_id");
--> statement-breakpoint
SELECT audit.attach('app.invoice_time_entries');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.invoice_time_entries');
