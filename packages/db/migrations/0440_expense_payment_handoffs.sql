-- 0440_expense_payment_handoffs (P7 unit H15): "this amount is owed to (or by) this employee". People writes open and
-- cancelled; every other move comes through ExpensePayoutPort (Finance F16, F32). One live handoff per source and kind
-- (a cancelled one does not block a new one). Names are mirrored in src/schema/expenses-handoffs.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."expense_payment_handoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"amount_npr" numeric(18, 2) NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"finance_ref_id" uuid,
	"finance_reference" text,
	"picked_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"reopen_count" integer DEFAULT 0 NOT NULL,
	"reopen_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_payment_handoffs_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "expense_payment_handoffs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_payment_handoffs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "expense_payment_handoffs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "expense_payment_handoffs_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "expense_payment_handoffs_kind_check" CHECK ("kind" in ('expense_reimbursement', 'advance_disbursement', 'advance_refund_due', 'advance_payroll_recovery')),
	CONSTRAINT "expense_payment_handoffs_source_type_check" CHECK (("kind" = 'expense_reimbursement' AND "source_type" = 'expense_claim') OR ("kind" <> 'expense_reimbursement' AND "source_type" = 'travel_advance')),
	CONSTRAINT "expense_payment_handoffs_direction_check" CHECK (("kind" in ('expense_reimbursement', 'advance_disbursement') AND "direction" = 'pay_employee') OR ("kind" in ('advance_refund_due', 'advance_payroll_recovery') AND "direction" = 'collect_from_employee')),
	CONSTRAINT "expense_payment_handoffs_status_check" CHECK ("status" in ('open', 'picked', 'done', 'cancelled')),
	CONSTRAINT "expense_payment_handoffs_amount_check" CHECK ("amount_npr" > 0),
	CONSTRAINT "expense_payment_handoffs_done_check" CHECK (("status" = 'done') = ("done_at" IS NOT NULL)),
	CONSTRAINT "expense_payment_handoffs_reopen_count_check" CHECK ("reopen_count" >= 0),
	CONSTRAINT "expense_payment_handoffs_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "expense_payment_handoffs_live_source_unique" ON "app"."expense_payment_handoffs" USING btree ("tenant_id", "organization_id", "kind", "source_type", "source_id") WHERE "status" <> 'cancelled';
--> statement-breakpoint
CREATE INDEX "expense_payment_handoffs_tenant_org_status_idx" ON "app"."expense_payment_handoffs" USING btree ("tenant_id", "organization_id", "status", "kind");
--> statement-breakpoint
CREATE INDEX "expense_payment_handoffs_tenant_org_employee_idx" ON "app"."expense_payment_handoffs" USING btree ("tenant_id", "organization_id", "employee_id");
--> statement-breakpoint
SELECT audit.attach('app.expense_payment_handoffs');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.expense_payment_handoffs');
