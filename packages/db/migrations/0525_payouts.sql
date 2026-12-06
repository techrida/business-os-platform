-- 0525_payouts: payments the company made (P7 unit F11). A payout is recorded by one person against an approved
-- payment request (one line per request line it pays) and confirmed by a different person; confirming numbers it
-- (PV-{FY}-{seq:05}), freezes the NPR snapshot and settles the bills through LedgerService (not here).
-- payouts changes only while recorded (payouts_guard); its lines must add up to its amount at commit
-- (payout_lines_sum, deferred) and change only while recorded; payout_proofs is append-only. bos_app cannot DELETE a
-- payout. Every table is audited and tenant-isolated. DDL only: no row is written. Runs as bos_owner.
ALTER TABLE "app"."payment_request_lines" ADD CONSTRAINT "payment_request_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id");
--> statement-breakpoint
CREATE TABLE "app"."payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text,
	"seq" bigint,
	"fiscal_year" text,
	"payee_kind" text NOT NULL,
	"vendor_id" uuid,
	"payment_request_id" uuid,
	"method" text NOT NULL,
	"from_bank_account_id" uuid,
	"payee_bank_last4" text,
	"currency" char(3) NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"paid_on" date NOT NULL,
	"bank_reference" text,
	"status" text DEFAULT 'recorded' NOT NULL,
	"recorded_by" uuid NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"sole_eligible_reason" text,
	"rejection_reason" text,
	"reversal_reason" text,
	"reversed_by" uuid,
	"reversed_at" timestamp with time zone,
	"fx_rate" numeric(18, 6),
	"fx_source" text,
	"fx_date" date,
	"amount_npr" numeric(18, 2),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payouts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payouts_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "payouts_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "seq"),
	CONSTRAINT "payouts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payouts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payouts_vendor_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "vendor_id") REFERENCES "app"."vendor_accounts"("tenant_id", "organization_id", "vendor_id"),
	CONSTRAINT "payouts_payment_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "payment_request_id") REFERENCES "app"."payment_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payouts_from_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "from_bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payouts_recorded_by_user_fk" FOREIGN KEY ("tenant_id", "recorded_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payouts_confirmed_by_user_fk" FOREIGN KEY ("tenant_id", "confirmed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payouts_reversed_by_user_fk" FOREIGN KEY ("tenant_id", "reversed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payouts_payee_kind_check" CHECK ("payee_kind" in ('vendor')),
	CONSTRAINT "payouts_method_check" CHECK ("method" in ('bank_transfer', 'qr', 'wire', 'cheque', 'cash')),
	CONSTRAINT "payouts_status_check" CHECK ("status" in ('recorded', 'confirmed', 'rejected', 'withdrawn', 'reversed')),
	CONSTRAINT "payouts_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "payouts_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "payouts_version_check" CHECK ("version" >= 1),
	CONSTRAINT "payouts_payee_check" CHECK ("payee_kind" = 'vendor' AND "vendor_id" IS NOT NULL AND "payment_request_id" IS NOT NULL),
	CONSTRAINT "payouts_from_account_check" CHECK ("from_bank_account_id" IS NOT NULL),
	CONSTRAINT "payouts_payee_bank_last4_check" CHECK ("payee_bank_last4" IS NULL OR "payee_bank_last4" ~ '^[A-Za-z0-9]{4}$'),
	CONSTRAINT "payouts_bank_reference_check" CHECK ("bank_reference" IS NULL OR btrim("bank_reference") <> ''),
	CONSTRAINT "payouts_confirmer_check" CHECK ("confirmed_by" IS NULL OR "confirmed_by" <> "recorded_by" OR "sole_eligible_reason" IS NOT NULL),
	CONSTRAINT "payouts_confirmation_status_check" CHECK (("status" IN ('confirmed', 'reversed')) = ("confirmed_by" IS NOT NULL AND "confirmed_at" IS NOT NULL)),
	CONSTRAINT "payouts_snapshot_status_check" CHECK ("status" NOT IN ('confirmed', 'reversed') OR ("fx_rate" IS NOT NULL AND "amount_npr" IS NOT NULL)),
	CONSTRAINT "payouts_rejection_reason_check" CHECK ("status" <> 'rejected' OR ("rejection_reason" IS NOT NULL AND btrim("rejection_reason") <> '')),
	CONSTRAINT "payouts_reversal_check" CHECK (("status" = 'reversed') = ("reversal_reason" IS NOT NULL AND "reversed_by" IS NOT NULL AND "reversed_at" IS NOT NULL)),
	CONSTRAINT "payouts_number_complete_check" CHECK (("number" IS NULL) = ("seq" IS NULL) AND ("number" IS NULL) = ("fiscal_year" IS NULL)),
	CONSTRAINT "payouts_number_status_check" CHECK (("status" IN ('confirmed', 'reversed')) = ("number" IS NOT NULL)),
	CONSTRAINT "payouts_number_format_check" CHECK ("number" IS NULL OR ("number" LIKE 'PV-%' AND "seq" >= 1))
);
--> statement-breakpoint
CREATE INDEX "payouts_tenant_org_status_idx" ON "app"."payouts" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
CREATE INDEX "payouts_tenant_org_payment_request_idx" ON "app"."payouts" USING btree ("tenant_id", "organization_id", "payment_request_id");
--> statement-breakpoint
CREATE INDEX "payouts_tenant_org_vendor_idx" ON "app"."payouts" USING btree ("tenant_id", "organization_id", "vendor_id");
--> statement-breakpoint
CREATE TABLE "app"."payout_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"payout_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"source_kind" text NOT NULL,
	"payment_request_line_id" uuid,
	"open_item_id" uuid,
	"amount" numeric(18, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payout_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payout_lines_tenant_org_payout_line_no_unique" UNIQUE("tenant_id", "organization_id", "payout_id", "line_no"),
	CONSTRAINT "payout_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payout_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payout_lines_payout_fk" FOREIGN KEY ("tenant_id", "organization_id", "payout_id") REFERENCES "app"."payouts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payout_lines_payment_request_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "payment_request_line_id") REFERENCES "app"."payment_request_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payout_lines_open_item_fk" FOREIGN KEY ("tenant_id", "organization_id", "open_item_id") REFERENCES "app"."open_items"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payout_lines_source_kind_check" CHECK ("source_kind" in ('payment_request_line', 'open_item')),
	CONSTRAINT "payout_lines_line_no_check" CHECK ("line_no" >= 1),
	CONSTRAINT "payout_lines_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "payout_lines_source_check" CHECK (("source_kind" = 'payment_request_line') = ("payment_request_line_id" IS NOT NULL) AND ("source_kind" <> 'open_item' OR "open_item_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "payout_lines_tenant_org_open_item_idx" ON "app"."payout_lines" USING btree ("tenant_id", "organization_id", "open_item_id");
--> statement-breakpoint
CREATE INDEX "payout_lines_tenant_org_request_line_idx" ON "app"."payout_lines" USING btree ("tenant_id", "organization_id", "payment_request_line_id");
--> statement-breakpoint
CREATE TABLE "app"."payout_proofs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"payout_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payout_proofs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payout_proofs_tenant_org_payout_document_unique" UNIQUE("tenant_id", "organization_id", "payout_id", "document_id"),
	CONSTRAINT "payout_proofs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payout_proofs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payout_proofs_payout_fk" FOREIGN KEY ("tenant_id", "organization_id", "payout_id") REFERENCES "app"."payouts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payout_proofs_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payout_proofs_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id")
);
--> statement-breakpoint
CREATE INDEX "payout_proofs_tenant_org_document_idx" ON "app"."payout_proofs" USING btree ("tenant_id", "organization_id", "document_id");
--> statement-breakpoint
-- ---------------------------------------------------------------------------------------------------------------
-- Triggers. Not SECURITY DEFINER. Errors are check_violation with the named pseudo-constraint, as 0019 does.
-- ---------------------------------------------------------------------------------------------------------------

-- The lifecycle: recorded goes to confirmed, rejected or withdrawn; confirmed goes to reversed; nothing else moves.
-- While recorded the payee, the request, the recorder and created_at are fixed; afterwards only status, version and
-- updated_at change, plus the three reversal columns on the move to reversed.
CREATE FUNCTION "app"."payouts_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_ignored text[] := ARRAY['status', 'version', 'updated_at'];
BEGIN
	IF NEW."status" <> OLD."status" AND NOT (
		(OLD."status" = 'recorded' AND NEW."status" IN ('confirmed', 'rejected', 'withdrawn'))
		OR (OLD."status" = 'confirmed' AND NEW."status" = 'reversed')
	) THEN
		RAISE EXCEPTION 'payout %: status % cannot become %', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_status_transition_check';
	END IF;
	IF OLD."status" = 'recorded' AND (
		NEW."recorded_by" IS DISTINCT FROM OLD."recorded_by"
		OR NEW."payee_kind" IS DISTINCT FROM OLD."payee_kind"
		OR NEW."vendor_id" IS DISTINCT FROM OLD."vendor_id"
		OR NEW."payment_request_id" IS DISTINCT FROM OLD."payment_request_id"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
	) THEN
		RAISE EXCEPTION 'payout %: a % payout keeps its content', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_frozen_check';
	END IF;
	IF OLD."status" <> 'recorded' THEN
		IF OLD."status" = 'confirmed' AND NEW."status" = 'reversed' THEN
			v_ignored := v_ignored || ARRAY['reversal_reason', 'reversed_by', 'reversed_at'];
		END IF;
		IF to_jsonb(NEW) - v_ignored IS DISTINCT FROM to_jsonb(OLD) - v_ignored THEN
			RAISE EXCEPTION 'payout %: a % payout keeps its content', OLD."id", OLD."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_frozen_check';
		END IF;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."payouts_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "payouts_guard" BEFORE UPDATE ON "app"."payouts"
FOR EACH ROW EXECUTE FUNCTION "app"."payouts_guard"();
--> statement-breakpoint
-- Lines are added, changed or removed only while their payout is recorded.
CREATE FUNCTION "app"."payout_lines_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_row record;
	v_status text;
BEGIN
	IF TG_OP = 'DELETE' THEN
		v_row := OLD;
	ELSE
		v_row := NEW;
	END IF;
	SELECT p."status" INTO v_status FROM "app"."payouts" p
		WHERE p."tenant_id" = v_row."tenant_id" AND p."organization_id" = v_row."organization_id"
			AND p."id" = v_row."payout_id";
	IF v_status IS DISTINCT FROM 'recorded' THEN
		RAISE EXCEPTION 'payout %: lines change only while recorded', v_row."payout_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_lines_frozen_check';
	END IF;
	IF TG_OP = 'UPDATE' THEN
		SELECT p."status" INTO v_status FROM "app"."payouts" p
			WHERE p."tenant_id" = OLD."tenant_id" AND p."organization_id" = OLD."organization_id"
				AND p."id" = OLD."payout_id";
		IF v_status IS DISTINCT FROM 'recorded' THEN
			RAISE EXCEPTION 'payout %: lines change only while recorded', OLD."payout_id"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_lines_frozen_check';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."payout_lines_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "payout_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."payout_lines"
FOR EACH ROW EXECUTE FUNCTION "app"."payout_lines_guard"();
--> statement-breakpoint
-- At commit, a payout's lines add up to its amount (a payout with no line fails too).
CREATE FUNCTION "app"."payout_lines_sum"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_tenant uuid;
	v_org uuid;
	v_payout uuid;
	v_amount numeric;
	v_sum numeric;
BEGIN
	IF TG_TABLE_NAME = 'payouts' THEN
		v_tenant := NEW."tenant_id";
		v_org := NEW."organization_id";
		v_payout := NEW."id";
	ELSIF TG_OP = 'DELETE' THEN
		v_tenant := OLD."tenant_id";
		v_org := OLD."organization_id";
		v_payout := OLD."payout_id";
	ELSE
		v_tenant := NEW."tenant_id";
		v_org := NEW."organization_id";
		v_payout := NEW."payout_id";
	END IF;
	SELECT p."amount" INTO v_amount FROM "app"."payouts" p
		WHERE p."tenant_id" = v_tenant AND p."organization_id" = v_org AND p."id" = v_payout;
	IF NOT FOUND THEN
		RETURN NULL;
	END IF;
	SELECT COALESCE(sum(l."amount"), 0) INTO v_sum FROM "app"."payout_lines" l
		WHERE l."tenant_id" = v_tenant AND l."organization_id" = v_org AND l."payout_id" = v_payout;
	IF v_sum <> v_amount THEN
		RAISE EXCEPTION 'payout %: lines total % but the payout is %', v_payout, v_sum, v_amount
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_lines_sum_check';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."payout_lines_sum"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "payout_lines_sum" AFTER INSERT OR UPDATE OR DELETE ON "app"."payout_lines"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "app"."payout_lines_sum"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "payouts_lines_sum" AFTER INSERT OR UPDATE OF "amount" ON "app"."payouts"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "app"."payout_lines_sum"();
--> statement-breakpoint
-- Proof links are never rewritten or removed (the raise function is 0019's).
CREATE TRIGGER "payout_proofs_append_only" BEFORE UPDATE OR DELETE ON "app"."payout_proofs"
FOR EACH ROW EXECUTE FUNCTION "app"."ledger_append_only"();
--> statement-breakpoint
-- ---------------------------------------------------------------------------------------------------------------
-- Privileges, audit and the tenant rule. payout_lines keeps DELETE: an update of a recorded payout replaces its lines.
-- ---------------------------------------------------------------------------------------------------------------
REVOKE DELETE ON "app"."payouts" FROM "bos_app";
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "app"."payout_proofs" FROM "bos_app";
--> statement-breakpoint
SELECT audit.attach('app.payouts');
--> statement-breakpoint
SELECT audit.attach('app.payout_lines');
--> statement-breakpoint
SELECT audit.attach('app.payout_proofs');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payouts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payout_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payout_proofs');
--> statement-breakpoint
