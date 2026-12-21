-- P7 unit F17: the account a receipt landed in, the cash account and cheque of a payout, and the cash-account key on
-- journal lines. Old receipts keep both deposit columns empty and stay on the role bank_unassigned until assigned.
ALTER TABLE "app"."payments" ADD COLUMN "deposit_bank_account_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payments" ADD COLUMN "deposit_cash_account_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payments" ADD CONSTRAINT "payments_deposit_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "deposit_bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payments" ADD CONSTRAINT "payments_deposit_cash_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "deposit_cash_account_id") REFERENCES "app"."cash_accounts"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payments" ADD CONSTRAINT "payments_deposit_account_check" CHECK ("deposit_bank_account_id" IS NULL OR "deposit_cash_account_id" IS NULL);
--> statement-breakpoint
ALTER TABLE "app"."journal_lines" ADD CONSTRAINT "journal_lines_cash_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "cash_account_id") REFERENCES "app"."cash_accounts"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD COLUMN "from_cash_account_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD COLUMN "cheque_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_from_cash_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "from_cash_account_id") REFERENCES "app"."cash_accounts"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_cheque_fk" FOREIGN KEY ("tenant_id", "organization_id", "cheque_id") REFERENCES "app"."cheques"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payouts" DROP CONSTRAINT "payouts_from_account_check";
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_from_account_check" CHECK (num_nonnulls("from_bank_account_id", "from_cash_account_id") = 1);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "app"."payments_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF NEW."status" <> OLD."status" AND NOT (
		(OLD."status" = 'submitted' AND NEW."status" IN ('verified', 'rejected', 'withdrawn'))
		OR (OLD."status" = 'verified' AND NEW."status" = 'reversed')
	) THEN
		RAISE EXCEPTION 'payment %: status % cannot become %', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_status_transition_check';
	END IF;
	IF OLD."status" <> 'submitted' THEN
		IF OLD."status" = 'verified' AND NEW."status" = 'verified'
			AND OLD."deposit_bank_account_id" IS NULL AND OLD."deposit_cash_account_id" IS NULL THEN
			IF to_jsonb(NEW) - 'status' - 'version' - 'updated_at' - 'settles' - 'settles_npr'
				- 'customer_party_kind' - 'deposit_bank_account_id' - 'deposit_cash_account_id'
				IS DISTINCT FROM to_jsonb(OLD) - 'status' - 'version' - 'updated_at' - 'settles' - 'settles_npr'
				- 'customer_party_kind' - 'deposit_bank_account_id' - 'deposit_cash_account_id' THEN
				RAISE EXCEPTION 'payment %: a % payment keeps its content (only its status may change)', OLD."id", OLD."status"
					USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_frozen_check';
			END IF;
		ELSIF to_jsonb(NEW) - 'status' - 'version' - 'updated_at' - 'settles' - 'settles_npr'
			- 'customer_party_kind'
			IS DISTINCT FROM to_jsonb(OLD) - 'status' - 'version' - 'updated_at' - 'settles' - 'settles_npr'
			- 'customer_party_kind' THEN
			RAISE EXCEPTION 'payment %: a % payment keeps its content (only its status may change)', OLD."id", OLD."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_frozen_check';
		END IF;
	END IF;
	RETURN NEW;
END;
$$;
