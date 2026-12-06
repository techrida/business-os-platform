-- 0871_quotation_payment_term_snapshot: the payment term of a submitted quotation version is frozen with it (C18).
--
-- Renaming or retiring a payment term used to change it on quotations already sent. The submit now copies the term's
-- id, code, name and days into payment_term_snapshot (PaymentTermSnapshot, packages/contracts/src/quotations.ts), and
-- the PDF render and the portal quotation view show that name.
--   * Written by the submit UPDATE, where OLD.status is draft or returned.
--   * NULL for versions submitted before this migration; readers then show the live term.
--   * Not a material column (it is not part of the approval hash), so it is not in the freeze list of
--     quotation_versions_guard, which is not touched. A separate trigger refuses any change once the version has
--     left draft or returned (CH-40). The gate is OLD.status, as in the main guard.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD COLUMN "payment_term_snapshot" jsonb;
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD CONSTRAINT "quotation_versions_payment_term_snapshot_check" CHECK ("payment_term_snapshot" IS NULL OR jsonb_typeof("payment_term_snapshot") = 'object');
--> statement-breakpoint
CREATE FUNCTION "app"."quotation_versions_payment_term_snapshot_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF OLD."status" NOT IN ('draft', 'returned')
		AND NEW."payment_term_snapshot" IS DISTINCT FROM OLD."payment_term_snapshot" THEN
		RAISE EXCEPTION 'quotation version %: the payment term is frozen once the version is submitted', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'quotation_versions_payment_term_snapshot_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."quotation_versions_payment_term_snapshot_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "quotation_versions_payment_term_snapshot_guard" BEFORE UPDATE ON "app"."quotation_versions"
FOR EACH ROW EXECUTE FUNCTION "app"."quotation_versions_payment_term_snapshot_guard"();
