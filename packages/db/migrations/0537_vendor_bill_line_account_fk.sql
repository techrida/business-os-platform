-- 0537_vendor_bill_line_account_fk (P7 unit F04): bill lines name a real expense account, and the account may be
-- empty (Supply's stock lines, unit S27). Old rows are checked first; the key is validated only when all pass.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."vendor_bill_lines" ALTER COLUMN "account_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."vendor_bill_lines" ADD CONSTRAINT "vendor_bill_lines_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "account_id") REFERENCES "app"."expense_accounts"("tenant_id", "organization_id", "id") NOT VALID;
--> statement-breakpoint
DO $$
DECLARE
  v_count bigint;
BEGIN
  SELECT count(*) INTO v_count
  FROM app.vendor_bill_lines vbl
  WHERE vbl.account_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM app.expense_accounts ea
      WHERE ea.tenant_id = vbl.tenant_id
        AND ea.organization_id = vbl.organization_id
        AND ea.id = vbl.account_id
    );
  IF v_count = 0 THEN
    ALTER TABLE "app"."vendor_bill_lines" VALIDATE CONSTRAINT "vendor_bill_lines_account_fk";
  ELSE
    RAISE NOTICE 'vendor_bill_lines_account_fk left NOT VALID: % bill lines name an unknown expense account', v_count;
  END IF;
END $$;
