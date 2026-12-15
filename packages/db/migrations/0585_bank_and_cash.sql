-- P7 unit F17: cash accounts, bank entries (money movements with no business document) and the cheque register.
-- Bank entries are numbered BE-<FY>-<seq> and posted at confirm; cash accounts are retired, never deleted.
-- All three tables are entity-owned and get the tenant rule (X-T01) here, in their creating migration.
CREATE TABLE "app"."cash_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"currency" char(3) NOT NULL,
	"custodian_user_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "cash_accounts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "cash_accounts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "cash_accounts_custodian_user_id_user_fk" FOREIGN KEY ("tenant_id", "custodian_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "cash_accounts_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "cash_accounts_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "cash_accounts_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "cash_accounts_retired_at_check" CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "cash_accounts_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "cash_accounts_tenant_org_name_unique" ON "app"."cash_accounts" USING btree ("tenant_id","organization_id",lower("name"));
--> statement-breakpoint
CREATE TABLE "app"."bank_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text,
	"seq" bigint,
	"fiscal_year" text,
	"kind" text NOT NULL,
	"from_bank_account_id" uuid,
	"from_cash_account_id" uuid,
	"to_bank_account_id" uuid,
	"to_cash_account_id" uuid,
	"amount" numeric(18, 2) NOT NULL,
	"currency" char(3) NOT NULL,
	"entry_date" date NOT NULL,
	"reference" text,
	"memo" text,
	"status" text DEFAULT 'recorded' NOT NULL,
	"recorded_by" uuid NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"sole_eligible_reason" text,
	"reversal_reason" text,
	"fx_rate" numeric(18, 6),
	"fx_source" text,
	"fx_date" date,
	"amount_npr" numeric(18, 2),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "bank_entries_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "bank_entries_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_entries_kind_check" CHECK ("kind" in ('transfer', 'bank_charge', 'interest', 'cash_deposit', 'cash_withdrawal')),
	CONSTRAINT "bank_entries_from_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "from_bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_entries_from_cash_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "from_cash_account_id") REFERENCES "app"."cash_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_entries_to_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "to_bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_entries_to_cash_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "to_cash_account_id") REFERENCES "app"."cash_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "bank_entries_status_check" CHECK ("status" in ('recorded', 'confirmed', 'reversed')),
	CONSTRAINT "bank_entries_recorded_by_user_fk" FOREIGN KEY ("tenant_id", "recorded_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "bank_entries_confirmed_by_user_fk" FOREIGN KEY ("tenant_id", "confirmed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "bank_entries_version_check" CHECK ("version" >= 1),
	CONSTRAINT "bank_entries_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "bank_entries_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "seq"),
	CONSTRAINT "bank_entries_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "bank_entries_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "bank_entries_accounts_check" CHECK (num_nonnulls("from_bank_account_id", "from_cash_account_id") <= 1 AND num_nonnulls("to_bank_account_id", "to_cash_account_id") <= 1 AND ("kind" <> 'transfer' OR ("from_bank_account_id" IS NOT NULL AND "to_bank_account_id" IS NOT NULL)) AND ("kind" <> 'bank_charge' OR "from_bank_account_id" IS NOT NULL) AND ("kind" <> 'interest' OR "to_bank_account_id" IS NOT NULL) AND ("kind" <> 'cash_deposit' OR ("from_cash_account_id" IS NOT NULL AND "to_bank_account_id" IS NOT NULL)) AND ("kind" <> 'cash_withdrawal' OR ("from_bank_account_id" IS NOT NULL AND "to_cash_account_id" IS NOT NULL))),
	CONSTRAINT "bank_entries_confirmer_check" CHECK ("confirmed_by" IS NULL OR "confirmed_by" <> "recorded_by" OR "sole_eligible_reason" IS NOT NULL),
	CONSTRAINT "bank_entries_number_complete_check" CHECK (("number" IS NULL) = ("seq" IS NULL) AND ("number" IS NULL) = ("fiscal_year" IS NULL)),
	CONSTRAINT "bank_entries_number_status_check" CHECK (("status" IN ('confirmed', 'reversed')) = ("number" IS NOT NULL)),
	CONSTRAINT "bank_entries_number_format_check" CHECK ("number" IS NULL OR ("number" LIKE 'BE-%' AND "seq" >= 1)),
	CONSTRAINT "bank_entries_reversal_check" CHECK ("status" <> 'reversed' OR ("reversal_reason" IS NOT NULL AND btrim("reversal_reason") <> ''))
);
--> statement-breakpoint
CREATE INDEX "bank_entries_tenant_org_status_idx" ON "app"."bank_entries" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
CREATE INDEX "bank_entries_tenant_org_date_idx" ON "app"."bank_entries" USING btree ("tenant_id","organization_id","entry_date");
--> statement-breakpoint
CREATE TABLE "app"."cheques" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"cheque_no" text NOT NULL,
	"cheque_date" date NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"currency" char(3) NOT NULL,
	"party_name" text NOT NULL,
	"payout_id" uuid,
	"payment_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"cleared_on" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cheques_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "cheques_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "cheques_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "cheques_direction_check" CHECK ("direction" in ('issued', 'received')),
	CONSTRAINT "cheques_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "cheques_payout_fk" FOREIGN KEY ("tenant_id", "organization_id", "payout_id") REFERENCES "app"."payouts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "cheques_payment_fk" FOREIGN KEY ("tenant_id", "organization_id", "payment_id") REFERENCES "app"."payments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "cheques_status_check" CHECK ("status" in ('open', 'cleared', 'bounced', 'cancelled', 'stale')),
	CONSTRAINT "cheques_version_check" CHECK ("version" >= 1),
	CONSTRAINT "cheques_tenant_org_account_direction_no_unique" UNIQUE("tenant_id", "organization_id", "bank_account_id", "direction", "cheque_no"),
	CONSTRAINT "cheques_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "cheques_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "cheques_link_check" CHECK (("payout_id" IS NULL OR "direction" = 'issued') AND ("payment_id" IS NULL OR "direction" = 'received')),
	CONSTRAINT "cheques_cleared_check" CHECK (("status" = 'cleared') = ("cleared_on" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "cheques_tenant_org_status_idx" ON "app"."cheques" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
SELECT audit.attach('app.cash_accounts');
--> statement-breakpoint
SELECT audit.attach('app.bank_entries');
--> statement-breakpoint
SELECT audit.attach('app.cheques');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.cash_accounts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.bank_entries');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.cheques');
--> statement-breakpoint
REVOKE DELETE ON "app"."cash_accounts" FROM "bos_app";
--> statement-breakpoint
REVOKE DELETE ON "app"."bank_entries" FROM "bos_app";
--> statement-breakpoint
REVOKE DELETE ON "app"."cheques" FROM "bos_app";
--> statement-breakpoint
CREATE FUNCTION "app"."cash_accounts_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'cash_accounts: retire the account, never delete it'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'cash_accounts_no_delete';
	END IF;
	IF NEW."currency" IS DISTINCT FROM OLD."currency" THEN
		RAISE EXCEPTION 'cash_accounts: currency is fixed once created'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'cash_accounts_frozen';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."cash_accounts_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "cash_accounts_guard" BEFORE UPDATE OR DELETE ON "app"."cash_accounts"
FOR EACH ROW EXECUTE FUNCTION "app"."cash_accounts_guard"();
--> statement-breakpoint
CREATE FUNCTION "app"."bank_entries_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF NEW."status" <> OLD."status" AND NOT (
		(OLD."status" = 'recorded' AND NEW."status" = 'confirmed')
		OR (OLD."status" = 'confirmed' AND NEW."status" = 'reversed')
	) THEN
		RAISE EXCEPTION 'bank entry %: status % cannot become %', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'bank_entries_status_transition_check';
	END IF;
	IF OLD."status" = 'recorded' AND (
		NEW."recorded_by" IS DISTINCT FROM OLD."recorded_by"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
	) THEN
		RAISE EXCEPTION 'bank entry %: a % entry keeps its content', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'bank_entries_frozen_check';
	END IF;
	IF OLD."status" <> 'recorded' THEN
		IF OLD."status" = 'confirmed' AND NEW."status" = 'reversed' THEN
			IF to_jsonb(NEW) - 'status' - 'version' - 'updated_at' - 'reversal_reason'
				IS DISTINCT FROM to_jsonb(OLD) - 'status' - 'version' - 'updated_at' - 'reversal_reason' THEN
				RAISE EXCEPTION 'bank entry %: a % entry keeps its content', OLD."id", OLD."status"
					USING ERRCODE = 'check_violation', CONSTRAINT = 'bank_entries_frozen_check';
			END IF;
		ELSIF to_jsonb(NEW) - 'status' - 'version' - 'updated_at'
			IS DISTINCT FROM to_jsonb(OLD) - 'status' - 'version' - 'updated_at' THEN
			RAISE EXCEPTION 'bank entry %: a % entry keeps its content', OLD."id", OLD."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'bank_entries_frozen_check';
		END IF;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."bank_entries_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "bank_entries_guard" BEFORE UPDATE ON "app"."bank_entries"
FOR EACH ROW EXECUTE FUNCTION "app"."bank_entries_guard"();
--> statement-breakpoint
CREATE FUNCTION "app"."cheques_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF NEW."status" <> OLD."status" AND NOT (
		OLD."status" = 'open' AND NEW."status" IN ('cleared', 'bounced', 'cancelled', 'stale')
	) THEN
		RAISE EXCEPTION 'cheque %: status % cannot become %', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'cheques_status_transition_check';
	END IF;
	IF OLD."status" <> 'open' THEN
		IF to_jsonb(NEW) - 'version' - 'updated_at'
			IS DISTINCT FROM to_jsonb(OLD) - 'version' - 'updated_at' THEN
			RAISE EXCEPTION 'cheque %: a % cheque keeps its content', OLD."id", OLD."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'cheques_frozen_check';
		END IF;
	ELSIF NEW."direction" IS DISTINCT FROM OLD."direction"
		OR NEW."bank_account_id" IS DISTINCT FROM OLD."bank_account_id"
		OR NEW."cheque_no" IS DISTINCT FROM OLD."cheque_no"
		OR NEW."amount" IS DISTINCT FROM OLD."amount"
		OR NEW."currency" IS DISTINCT FROM OLD."currency"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
		RAISE EXCEPTION 'cheque %: a % cheque keeps its content', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'cheques_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."cheques_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "cheques_guard" BEFORE UPDATE ON "app"."cheques"
FOR EACH ROW EXECUTE FUNCTION "app"."cheques_guard"();
