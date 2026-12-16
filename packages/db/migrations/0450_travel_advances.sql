-- 0450_travel_advances (P7 unit H16): travel advances and their append-only ledger. Outstanding of an advance =
-- sum(advance_ledger_entries.amount_npr); outstanding on a date = the same sum over entry_date <= the date.
-- Also adds the foreign key from expense_claims.advance_id (a plain column since 0395).
-- Names are mirrored in src/schema/expenses-advances.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."travel_advances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"destination" text NOT NULL,
	"trip_start" date NOT NULL,
	"trip_end" date NOT NULL,
	"currency" char(3) DEFAULT 'NPR' NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"fx_rate" numeric(18, 6) NOT NULL,
	"fx_rate_date" date NOT NULL,
	"fx_rate_source" text NOT NULL,
	"amount_npr" numeric(18, 2) NOT NULL,
	"cost_center_id" uuid NOT NULL,
	"project_id" uuid,
	"settlement_due_date" date,
	"over_policy" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"approval_request_id" uuid,
	"filed_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"disbursed_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_advances_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "travel_advances_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "travel_advances_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "travel_advances_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "travel_advances_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "travel_advances_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "travel_advances_cost_center_fk" FOREIGN KEY ("tenant_id", "organization_id", "cost_center_id") REFERENCES "app"."cost_centers"("tenant_id", "organization_id", "id"),
	CONSTRAINT "travel_advances_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "travel_advances_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "travel_advances_filed_by_user_fk" FOREIGN KEY ("tenant_id", "filed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "travel_advances_status_check" CHECK ("status" in ('draft', 'submitted', 'returned', 'rejected', 'cancelled', 'approved', 'disbursed', 'settled')),
	CONSTRAINT "travel_advances_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "travel_advances_amount_check" CHECK ("amount" > 0 AND "amount_npr" > 0 AND "fx_rate" > 0),
	CONSTRAINT "travel_advances_trip_check" CHECK ("trip_end" >= "trip_start"),
	CONSTRAINT "travel_advances_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "travel_advances_tenant_org_employee_idx" ON "app"."travel_advances" USING btree ("tenant_id", "organization_id", "employee_id", "created_at");
--> statement-breakpoint
CREATE INDEX "travel_advances_tenant_org_status_due_idx" ON "app"."travel_advances" USING btree ("tenant_id", "organization_id", "status", "settlement_due_date");
--> statement-breakpoint
SELECT audit.attach('app.travel_advances');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.travel_advances');
--> statement-breakpoint
CREATE TABLE "app"."advance_ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"advance_id" uuid NOT NULL,
	"entry_kind" text NOT NULL,
	"amount_npr" numeric(18, 2) NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"entry_date" date NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "advance_ledger_entries_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "advance_ledger_entries_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "advance_ledger_entries_source_unique" UNIQUE("tenant_id", "organization_id", "source_type", "source_id", "entry_kind"),
	CONSTRAINT "advance_ledger_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "advance_ledger_entries_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "advance_ledger_entries_advance_fk" FOREIGN KEY ("tenant_id", "organization_id", "advance_id") REFERENCES "app"."travel_advances"("tenant_id", "organization_id", "id"),
	CONSTRAINT "advance_ledger_entries_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "advance_ledger_entries_entry_kind_check" CHECK ("entry_kind" in ('disbursed', 'claim_applied', 'refund_received', 'payroll_recovered', 'written_off')),
	CONSTRAINT "advance_ledger_entries_source_type_check" CHECK ("source_type" in ('expense_payment_handoff', 'expense_claim', 'payroll_input_line', 'manual')),
	CONSTRAINT "advance_ledger_entries_sign_check" CHECK (("entry_kind" = 'disbursed' AND "amount_npr" > 0) OR ("entry_kind" <> 'disbursed' AND "amount_npr" < 0))
);
--> statement-breakpoint
CREATE INDEX "advance_ledger_entries_tenant_org_advance_date_idx" ON "app"."advance_ledger_entries" USING btree ("tenant_id", "organization_id", "advance_id", "entry_date");
--> statement-breakpoint
CREATE TRIGGER "advance_ledger_entries_append_only" BEFORE UPDATE OR DELETE ON "app"."advance_ledger_entries" FOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();
--> statement-breakpoint
SELECT audit.attach('app.advance_ledger_entries');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.advance_ledger_entries');
--> statement-breakpoint
ALTER TABLE "app"."expense_claims" ADD CONSTRAINT "expense_claims_advance_fk" FOREIGN KEY ("tenant_id", "organization_id", "advance_id") REFERENCES "app"."travel_advances"("tenant_id", "organization_id", "id");
