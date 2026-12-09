-- 0701_purchase_request_project_fk: a purchase request's project is a real project of the same entity (unit S01).
--
-- project_id had no FK because there was no project table when purchase requests were built
-- (packages/db/src/schema/procurement.ts:99-100). Before the FK is added, every project_id that names no project
-- of the request's own entity is set to NULL. The row audit trigger of purchase_requests (0008, attached in 0033)
-- writes one `purchase_requests.update` event per repaired request with the old project_id in `before`, as
-- system:migration-0701. The count is RAISE NOTICEd. Running the repair again finds nothing.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0701', true),
	set_config('bos.correlation_id', 'migration-0701:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
DO $$
DECLARE
	v_repaired bigint;
BEGIN
	UPDATE "app"."purchase_requests" pr
	SET "project_id" = NULL
	WHERE pr."project_id" IS NOT NULL
		AND NOT EXISTS (
			SELECT 1 FROM "app"."projects" p
			WHERE p."tenant_id" = pr."tenant_id"
				AND p."organization_id" = pr."organization_id"
				AND p."id" = pr."project_id"
		);
	GET DIAGNOSTICS v_repaired = ROW_COUNT;
	RAISE NOTICE 'migration-0701: purchase requests whose project did not exist in their entity, now without a project=%', v_repaired;
END
$$;
--> statement-breakpoint
ALTER TABLE "app"."purchase_requests"
	ADD CONSTRAINT "purchase_requests_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id");
