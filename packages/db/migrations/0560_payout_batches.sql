-- F14 (P7): payment batches and the batch link on payouts.
CREATE TABLE "app"."payout_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text NOT NULL,
	"seq" bigint NOT NULL,
	"fiscal_year" text NOT NULL,
	"from_bank_account_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"contains_salary" boolean DEFAULT false NOT NULL,
	"export_document_id" uuid,
	"exported_at" timestamp with time zone,
	"exported_by" uuid,
	"export_count" integer DEFAULT 0 NOT NULL,
	"total_amount" numeric(18, 2) DEFAULT 0 NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payout_batches_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payout_batches_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "payout_batches_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "seq"),
	CONSTRAINT "payout_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payout_batches_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payout_batches_from_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "from_bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payout_batches_export_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "export_document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payout_batches_exported_by_user_fk" FOREIGN KEY ("tenant_id", "exported_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payout_batches_confirmed_by_user_fk" FOREIGN KEY ("tenant_id", "confirmed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payout_batches_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payout_batches_status_check" CHECK ("status" in ('draft', 'exported', 'confirmed', 'cancelled')),
	CONSTRAINT "payout_batches_version_check" CHECK ("version" >= 1),
	CONSTRAINT "payout_batches_number_format_check" CHECK ("number" LIKE 'PB-%' AND "seq" >= 1),
	CONSTRAINT "payout_batches_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "payout_batches_confirmed_check" CHECK (("status" = 'confirmed') = ("confirmed_at" IS NOT NULL AND "confirmed_by" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "payout_batches_tenant_org_status_idx" ON "app"."payout_batches" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD COLUMN "batch_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "batch_id") REFERENCES "app"."payout_batches"("tenant_id", "organization_id", "id");
--> statement-breakpoint
CREATE INDEX "payouts_tenant_org_batch_idx" ON "app"."payouts" USING btree ("tenant_id", "organization_id", "batch_id");
--> statement-breakpoint
CREATE FUNCTION "app"."payout_batches_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	-- 1. Confirmed and cancelled batches keep their content (only version and updated_at may move).
	IF OLD."status" IN ('confirmed', 'cancelled')
		AND to_jsonb(NEW) - 'version' - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'version' - 'updated_at'
	THEN
		RAISE EXCEPTION 'payout batch %: a % batch keeps its content', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_batches_frozen_check';
	END IF;
	-- 2. Allowed status moves: draft -> exported | cancelled, exported -> confirmed | cancelled.
	IF NEW."status" <> OLD."status" AND NOT (
		(OLD."status" = 'draft' AND NEW."status" IN ('exported', 'cancelled'))
		OR (OLD."status" = 'exported' AND NEW."status" IN ('confirmed', 'cancelled'))
	) THEN
		RAISE EXCEPTION 'payout batch %: status % cannot become %', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_batches_status_transition_check';
	END IF;
	-- 3. Fixed identity, paying account, salary flag and creator never change after insert.
	IF NEW."number" IS DISTINCT FROM OLD."number"
		OR NEW."seq" IS DISTINCT FROM OLD."seq"
		OR NEW."fiscal_year" IS DISTINCT FROM OLD."fiscal_year"
		OR NEW."from_bank_account_id" IS DISTINCT FROM OLD."from_bank_account_id"
		OR NEW."currency" IS DISTINCT FROM OLD."currency"
		OR NEW."contains_salary" IS DISTINCT FROM OLD."contains_salary"
		OR NEW."created_by" IS DISTINCT FROM OLD."created_by"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
	THEN
		RAISE EXCEPTION 'payout batch %: a % batch keeps its content', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_batches_frozen_check';
	END IF;
	-- 4. export_count never decreases.
	IF NEW."export_count" < OLD."export_count" THEN
		RAISE EXCEPTION 'payout batch %: a % batch keeps its content', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_batches_frozen_check';
	END IF;
	-- 5.
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."payout_batches_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "payout_batches_guard" BEFORE UPDATE ON "app"."payout_batches"
FOR EACH ROW EXECUTE FUNCTION "app"."payout_batches_guard"();
--> statement-breakpoint
REVOKE DELETE ON "app"."payout_batches" FROM "bos_app";
--> statement-breakpoint
SELECT audit.attach('app.payout_batches');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payout_batches');
--> statement-breakpoint
