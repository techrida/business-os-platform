-- PROD-U26: a staff row kept (closed) when its invitation was cancelled, because a record points at the person. The
-- ZITADEL user is gone, so the row can never be reactivated; the app shows "invite them again" instead. Cleared when
-- the row is used again (its status leaves inactive). Additive and safe to re-run.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0234', true),
	set_config('bos.correlation_id', 'migration-0234:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint

ALTER TABLE "app"."users" ADD COLUMN IF NOT EXISTS "invite_cancelled_at" timestamptz;
--> statement-breakpoint

-- Rows closed by a cancel before this column existed: the cancel audited `users.invite_cancelled` with removed
-- 'closed' and the ZITADEL user it deleted. Only a row still inactive and still holding that same ZITADEL user is
-- marked; a row used again since, or a plain deactivation, is not. A marked row is skipped, so a second run changes
-- nothing. The app.users row audit (0013) needs the tenant and an acting entity: the tenant's default entity, set per
-- row and cleared after.
DO $$
DECLARE
	closed record;
	v_marked bigint := 0;
BEGIN
	FOR closed IN
		SELECT u."id", u."tenant_id", e."occurred_at", o."id" AS "organization_id"
		FROM "app"."users" u
		JOIN LATERAL (
			SELECT ae."occurred_at", ae."meta"
			FROM "audit"."audit_events" ae
			WHERE ae."tenant_id" = u."tenant_id" AND ae."entity_type" = 'users' AND ae."entity_id" = u."id"::text
				AND ae."action" = 'users.invite_cancelled'
			ORDER BY ae."occurred_at" DESC, ae."id" DESC
			LIMIT 1
		) e ON e."meta" ->> 'removed' = 'closed' AND e."meta" ->> 'zitadelUserId' = u."zitadel_user_id"
		JOIN "app"."organizations" o ON o."tenant_id" = u."tenant_id" AND o."is_default"
		WHERE u."status" = 'inactive' AND u."invite_cancelled_at" IS NULL
	LOOP
		PERFORM set_config('bos.tenant_id', closed."tenant_id"::text, true);
		PERFORM set_config('bos.organization_id', closed."organization_id"::text, true);
		UPDATE "app"."users" SET "invite_cancelled_at" = closed."occurred_at" WHERE "id" = closed."id";
		v_marked := v_marked + 1;
	END LOOP;
	PERFORM set_config('bos.tenant_id', '', true);
	PERFORM set_config('bos.organization_id', '', true);
	RAISE NOTICE '0234: marked % row(s) a cancelled invitation closed', v_marked;
END
$$;
