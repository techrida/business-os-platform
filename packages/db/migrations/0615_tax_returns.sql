-- 0615_tax_returns (P7 unit F21): VAT returns (one row per revision) and tax payments, each paid by one payout to
-- the tax office (payee kind tax_authority). Widens the payout checks for the new payee kind and line kind and adds
-- payout_lines.tax_payment_id. No existing row changes; every existing payout and line passes the wider checks.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."tax_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"fiscal_period_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"figures" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"prepared_by" uuid,
	"prepared_at" timestamp with time zone,
	"filed_on" date,
	"filed_by" uuid,
	"filing_reference" text,
	"proof_document_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "tax_returns_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "tax_returns_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "tax_returns_kind_check" CHECK ("kind" in ('vat')),
	CONSTRAINT "tax_returns_fiscal_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "fiscal_period_id") REFERENCES "app"."fiscal_periods"("tenant_id", "organization_id", "id"),
	CONSTRAINT "tax_returns_status_check" CHECK ("status" in ('draft', 'prepared', 'filed', 'amended')),
	CONSTRAINT "tax_returns_prepared_by_user_fk" FOREIGN KEY ("tenant_id", "prepared_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "tax_returns_filed_by_user_fk" FOREIGN KEY ("tenant_id", "filed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "tax_returns_proof_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "proof_document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "tax_returns_version_check" CHECK ("version" >= 1),
	CONSTRAINT "tax_returns_tenant_org_kind_period_revision_unique" UNIQUE("tenant_id", "organization_id", "kind", "fiscal_period_id", "revision"),
	CONSTRAINT "tax_returns_revision_check" CHECK ("revision" >= 1),
	CONSTRAINT "tax_returns_filed_check" CHECK ("status" NOT IN ('filed', 'amended') OR ("filed_on" IS NOT NULL AND "filed_by" IS NOT NULL AND "filing_reference" IS NOT NULL))
);
--> statement-breakpoint
SELECT audit.attach('app.tax_returns');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.tax_returns');
--> statement-breakpoint
CREATE TABLE "app"."tax_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"fiscal_period_id" uuid NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"payout_id" uuid NOT NULL,
	"voucher_reference" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "tax_payments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "tax_payments_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "tax_payments_kind_check" CHECK ("kind" in ('vat', 'tds')),
	CONSTRAINT "tax_payments_fiscal_period_fk" FOREIGN KEY ("tenant_id", "organization_id", "fiscal_period_id") REFERENCES "app"."fiscal_periods"("tenant_id", "organization_id", "id"),
	CONSTRAINT "tax_payments_payout_fk" FOREIGN KEY ("tenant_id", "organization_id", "payout_id") REFERENCES "app"."payouts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "tax_payments_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "tax_payments_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE INDEX "tax_payments_tenant_org_payout_idx" ON "app"."tax_payments" USING btree ("tenant_id","organization_id","payout_id");
--> statement-breakpoint
CREATE INDEX "tax_payments_tenant_org_period_idx" ON "app"."tax_payments" USING btree ("tenant_id","organization_id","fiscal_period_id","kind");
--> statement-breakpoint
SELECT audit.attach('app.tax_payments');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.tax_payments');
--> statement-breakpoint
CREATE TRIGGER "tax_payments_append_only" BEFORE UPDATE OR DELETE ON "app"."tax_payments"
FOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();
--> statement-breakpoint
CREATE FUNCTION "app"."tax_returns_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'tax return %: a tax return is never deleted', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'tax_returns_delete_check';
	END IF;
	IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
		OR NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
		OR NEW."kind" IS DISTINCT FROM OLD."kind"
		OR NEW."fiscal_period_id" IS DISTINCT FROM OLD."fiscal_period_id"
		OR NEW."revision" IS DISTINCT FROM OLD."revision"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
		RAISE EXCEPTION 'tax return %: a % return keeps its content', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'tax_returns_frozen_check';
	END IF;
	IF OLD."status" = 'amended' THEN
		RAISE EXCEPTION 'tax return %: a % return keeps its content', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'tax_returns_frozen_check';
	END IF;
	IF NEW."status" <> OLD."status" AND NOT (
		(OLD."status" = 'draft' AND NEW."status" = 'prepared')
		OR (OLD."status" = 'prepared' AND NEW."status" = 'filed')
		OR (OLD."status" = 'filed' AND NEW."status" = 'amended')
	) THEN
		RAISE EXCEPTION 'tax return %: status % cannot become %', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'tax_returns_status_transition_check';
	END IF;
	IF OLD."status" = 'filed'
		AND to_jsonb(NEW) - 'status' - 'version' - 'updated_at'
			IS DISTINCT FROM to_jsonb(OLD) - 'status' - 'version' - 'updated_at' THEN
		RAISE EXCEPTION 'tax return %: a % return keeps its content', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'tax_returns_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."tax_returns_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "tax_returns_guard" BEFORE UPDATE OR DELETE ON "app"."tax_returns"
FOR EACH ROW EXECUTE FUNCTION "app"."tax_returns_guard"();
--> statement-breakpoint
ALTER TABLE "app"."payouts" DROP CONSTRAINT "payouts_payee_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_payee_kind_check" CHECK ("payee_kind" in ('vendor', 'employee', 'tax_authority'));
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD COLUMN "tax_payment_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD CONSTRAINT "payout_lines_tax_payment_fk" FOREIGN KEY ("tenant_id", "organization_id", "tax_payment_id") REFERENCES "app"."tax_payments"("tenant_id", "organization_id", "id");
--> statement-breakpoint
CREATE INDEX "payout_lines_tenant_org_tax_payment_idx" ON "app"."payout_lines" USING btree ("tenant_id","organization_id","tax_payment_id");
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" DROP CONSTRAINT "payout_lines_source_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD CONSTRAINT "payout_lines_source_kind_check" CHECK ("source_kind" in ('payment_request_line', 'open_item', 'advance', 'people_handoff', 'tax_liability'));
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" DROP CONSTRAINT "payout_lines_source_check";
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD CONSTRAINT "payout_lines_source_check" CHECK (("source_kind" = 'payment_request_line') = ("payment_request_line_id" IS NOT NULL) AND ("source_kind" <> 'open_item' OR "open_item_id" IS NOT NULL) AND ("source_kind" = 'people_handoff') = ("handoff_id" IS NOT NULL) AND ("source_kind" = 'tax_liability') = ("tax_payment_id" IS NOT NULL));
