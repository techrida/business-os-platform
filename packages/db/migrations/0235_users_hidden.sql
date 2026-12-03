-- PROD-U29: the staff directory lists people only. app.users.hidden_reason keeps a row out of the Users list and its
-- counts without deleting it (records may point at it, and the ZITADEL identity stays as it is):
--   'service_account'       a ZITADEL service (machine) user the sync mirrored before it skipped them;
--   'first_instance_admin'  the human admin ZITADEL's first-instance setup made, which bootstrap-prod records by id in
--                           app.idp_orgs.first_instance_admin_id of the staff org; the sync hides that person's row.
-- Additive and safe to re-run.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0235', true),
	set_config('bos.correlation_id', 'migration-0235:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint

ALTER TABLE "app"."users" ADD COLUMN IF NOT EXISTS "hidden_reason" text;
--> statement-breakpoint

ALTER TABLE "app"."users" DROP CONSTRAINT IF EXISTS "users_hidden_reason_check";
--> statement-breakpoint

ALTER TABLE "app"."users" ADD CONSTRAINT "users_hidden_reason_check"
	CHECK ("hidden_reason" IN ('service_account', 'first_instance_admin'));
--> statement-breakpoint

ALTER TABLE "app"."idp_orgs" ADD COLUMN IF NOT EXISTS "first_instance_admin_id" text;
--> statement-breakpoint

-- Rows mirrored from service users, whatever their status (finalize deactivates bos-bootstrap-sa, and no reconcile pass
-- reaches an inactive row). The sync wrote a ZITADEL user's name and email; only a service user has a name and no email
-- (ZITADEL requires one for a person). A person's first request writes neither, so a row with no name is never taken,
-- nor one with a request recorded. A hidden row is skipped, so a second run changes nothing. The app.users row audit
-- (0013) needs the tenant and an acting entity: the tenant's default entity, set per row and cleared after.
DO $$
DECLARE
	machine record;
	v_hidden bigint := 0;
BEGIN
	FOR machine IN
		SELECT u."id", u."tenant_id", o."id" AS "organization_id"
		FROM "app"."users" u
		JOIN "app"."organizations" o ON o."tenant_id" = u."tenant_id" AND o."is_default"
		WHERE u."hidden_reason" IS NULL AND u."email" IS NULL AND u."display_name" IS NOT NULL
			AND u."last_active_at" IS NULL
	LOOP
		PERFORM set_config('bos.tenant_id', machine."tenant_id"::text, true);
		PERFORM set_config('bos.organization_id', machine."organization_id"::text, true);
		UPDATE "app"."users" SET "hidden_reason" = 'service_account' WHERE "id" = machine."id";
		v_hidden := v_hidden + 1;
	END LOOP;
	PERFORM set_config('bos.tenant_id', '', true);
	PERFORM set_config('bos.organization_id', '', true);
	RAISE NOTICE '0235: hid % row(s) mirrored from service users', v_hidden;
END
$$;
