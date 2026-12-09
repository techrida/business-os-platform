-- 0940_invoice_reminders: the payment reminder log (unit C25, US-310). One row per decision about one invoice: an
-- automatic step of the entity's reminder rules (setting receivables.reminders) that fell due, or a reminder Finance
-- sent by hand. state is sent or skipped; a skipped row says why (skip_reason). Rows are never updated.
--   * invoice_reminders_one_auto_step_idx: an automatic step is decided once per invoice, also across two workers.
--     A manual reminder (step_key 'manual') may repeat.
--   * outbox_id: the email row the reminder queued (app.outbox). No foreign key: the outbox is drained and pruned.
--   * collection_activity_id: the collection call (app.activities) the step planned. No foreign key, as in
--     0113_payment_promises: app.activities has no (tenant_id, organization_id, id) key.
--   * recipients: the names and masked emails the reminder went to, never the full address.
-- Entity-owned, audited, tenant row rule. No data: the table starts empty.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."invoice_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"step_key" text NOT NULL,
	"due_on" date NOT NULL,
	"state" text NOT NULL,
	"skip_reason" text,
	"outbox_id" uuid,
	"recipients" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sent_by" uuid,
	"override_reason" text,
	"collection_activity_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_reminders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "invoice_reminders_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "invoice_reminders_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "invoice_reminders_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "invoice_reminders_invoice_fk" FOREIGN KEY ("tenant_id", "organization_id", "invoice_id") REFERENCES "app"."invoices"("tenant_id", "organization_id", "id"),
	CONSTRAINT "invoice_reminders_sent_by_fk" FOREIGN KEY ("tenant_id", "sent_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "invoice_reminders_step_key_check" CHECK ("step_key" ~ '^(before_[0-9]{1,3}|after_[0-9]{1,3}|on_due|manual)$'),
	CONSTRAINT "invoice_reminders_state_check" CHECK ("state" IN ('sent', 'skipped')),
	CONSTRAINT "invoice_reminders_skip_reason_check" CHECK ("skip_reason" IN ('settled', 'on_hold', 'promise_open', 'proof_pending', 'opted_out', 'no_recipient', 'superseded', 'switched_off')),
	CONSTRAINT "invoice_reminders_skipped_check" CHECK (("state" = 'skipped') = ("skip_reason" IS NOT NULL)),
	CONSTRAINT "invoice_reminders_override_reason_check" CHECK ("override_reason" IS NULL OR length("override_reason") BETWEEN 1 AND 1000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_reminders_one_auto_step_idx" ON "app"."invoice_reminders" USING btree ("tenant_id", "organization_id", "invoice_id", "step_key") WHERE "step_key" <> 'manual';
--> statement-breakpoint
CREATE INDEX "invoice_reminders_tenant_org_invoice_idx" ON "app"."invoice_reminders" USING btree ("tenant_id", "organization_id", "invoice_id", "created_at");
--> statement-breakpoint
SELECT audit.attach('app.invoice_reminders', ARRAY['recipients', 'override_reason']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.invoice_reminders');
