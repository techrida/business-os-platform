-- 0527_payment_request_bank_account_fk: the paying account of a payment request must be a company bank account of
-- the entity (P7 unit F11). Rows saved before 0143 may name another id, so the key is added NOT VALID (every new or
-- changed key is checked) and validated here only when no old row breaks it; otherwise the manual step of F11 says
-- what to do. Runs as bos_owner, so the count sees every tenant.
ALTER TABLE "app"."payment_requests" ADD CONSTRAINT "payment_requests_from_bank_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "from_bank_account_id") REFERENCES "app"."company_bank_accounts"("tenant_id", "organization_id", "id") NOT VALID;
--> statement-breakpoint
DO $$
DECLARE
	v_unknown bigint;
BEGIN
	SELECT count(*) INTO v_unknown FROM "app"."payment_requests" pr
		WHERE NOT EXISTS (
			SELECT 1 FROM "app"."company_bank_accounts" cba
			WHERE cba."tenant_id" = pr."tenant_id" AND cba."organization_id" = pr."organization_id"
				AND cba."id" = pr."from_bank_account_id"
		);
	IF v_unknown = 0 THEN
		ALTER TABLE "app"."payment_requests" VALIDATE CONSTRAINT "payment_requests_from_bank_account_fk";
	ELSE
		RAISE NOTICE 'payment_requests_from_bank_account_fk left NOT VALID: % rows name an unknown bank account', v_unknown;
	END IF;
END;
$$;
--> statement-breakpoint
