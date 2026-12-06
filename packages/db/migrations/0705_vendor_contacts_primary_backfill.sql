-- 0705_vendor_contacts_primary_backfill: every vendor that has contacts has one primary contact (unit S02).
--
-- vendor_contacts.is_primary exists since 0032 (unique per vendor: vendor_contacts_tenant_vendor_primary_unique) and
-- the API makes a vendor's first contact primary, but rows written before that rule, or a vendor whose primary
-- contact was deleted, have none. Vendor emails fall back to the primary contact when a vendor has no portal user,
-- so for each vendor with contacts and no primary one, its oldest contact (created_at, then id) becomes primary.
-- version is raised, as the API does when it changes a contact, so an open edit form reloads.
--   * vendor_contacts is tenant-level, so its row audit takes each tenant's default entity as the acting entity
--     (as 0193 does); bos.organization_id is reset to '' after each tenant. Audited as system:migration-0705.
--   * The count is RAISE NOTICEd. Running it again finds nothing: every such vendor now has a primary contact.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0705', true),
	set_config('bos.correlation_id', 'migration-0705:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
DO $$
DECLARE
	v_tenant uuid;
	v_default uuid;
	v_total bigint := 0;
	n bigint;
BEGIN
	FOR v_tenant, v_default IN
		SELECT o."tenant_id", o."id" FROM "app"."organizations" o WHERE o."is_default" ORDER BY o."tenant_id"
	LOOP
		PERFORM set_config('bos.tenant_id', v_tenant::text, true);
		PERFORM set_config('bos.organization_id', v_default::text, true);

		UPDATE "app"."vendor_contacts" c
		SET "is_primary" = true, "version" = c."version" + 1, "updated_at" = now()
		FROM (
			SELECT DISTINCT ON (vc."vendor_id") vc."id"
			FROM "app"."vendor_contacts" vc
			WHERE vc."tenant_id" = v_tenant
				AND NOT EXISTS (
					SELECT 1 FROM "app"."vendor_contacts" p
					WHERE p."tenant_id" = vc."tenant_id" AND p."vendor_id" = vc."vendor_id" AND p."is_primary"
				)
			ORDER BY vc."vendor_id", vc."created_at", vc."id"
		) oldest
		WHERE c."id" = oldest."id" AND c."tenant_id" = v_tenant;
		GET DIAGNOSTICS n = ROW_COUNT;
		v_total := v_total + n;

		PERFORM set_config('bos.tenant_id', '', true);
		PERFORM set_config('bos.organization_id', '', true);
	END LOOP;

	RAISE NOTICE 'migration-0705: vendors given a primary contact=%', v_total;
END
$$;
