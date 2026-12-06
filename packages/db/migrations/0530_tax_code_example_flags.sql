-- 0530_tax_code_example_flags (P7 unit F20): tax_codes and withholding_codes gain is_example (true until an
-- accountant's sign-off covers the row) and signoff_id (the adviser_signoffs row that cleared it, written by F08).
-- Withholding codes still at 0% (the seeded placeholders) become examples. Refers only to tables on main and to
-- adviser_signoffs (0350, unit F01).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."tax_codes" ADD COLUMN "is_example" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."tax_codes" ADD COLUMN "signoff_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."tax_codes" ADD CONSTRAINT "tax_codes_signoff_fk" FOREIGN KEY ("tenant_id", "signoff_id") REFERENCES "app"."adviser_signoffs"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."withholding_codes" ADD COLUMN "is_example" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."withholding_codes" ADD COLUMN "signoff_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."withholding_codes" ADD CONSTRAINT "withholding_codes_signoff_fk" FOREIGN KEY ("tenant_id", "signoff_id") REFERENCES "app"."adviser_signoffs"("tenant_id", "id");
--> statement-breakpoint
-- set_config(..., true) lasts to the end of the migrator's transaction. withholding_codes has no organization_id,
-- so the audit trigger reads bos.organization_id: the loop below sets one entity of each tenant before its update.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0530', true),
	set_config('bos.correlation_id', 'migration-0530:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
DO $$
DECLARE
	entity record;
BEGIN
	FOR entity IN
		SELECT DISTINCT ON (o."tenant_id") o."tenant_id", o."id"
		FROM "app"."organizations" o
		WHERE EXISTS (SELECT 1 FROM "app"."withholding_codes" w WHERE w."tenant_id" = o."tenant_id" AND w."rate_bp" = 0)
		ORDER BY o."tenant_id", o."id"
	LOOP
		PERFORM set_config('bos.tenant_id', entity."tenant_id"::text, true);
		PERFORM set_config('bos.organization_id', entity."id"::text, true);
		UPDATE "app"."withholding_codes" SET "is_example" = true WHERE "tenant_id" = entity."tenant_id" AND "rate_bp" = 0;
	END LOOP;
END
$$;
