-- 0872_sales_default_schedule_by_kind: the default billing split is chosen per sale kind (CH-9, C18), not once for
-- the whole company.
--
-- The single setting `sales.default_schedule` is replaced by `sales.default_schedule_by_kind`, one schedule per
-- sale kind of the quotation: { "goods": [...], "service": [...], "mixed": [...] }.
-- An entity that never saved the old key needs no row: the new default (goods 100% advance, service and mixed
-- 60/20/20) applies. An entity that did save one gets that same schedule for all three kinds, so nothing it bills
-- changes. A saved value that is not a JSON array is skipped and falls back to the new default.
--   * Append-only: the old rows stay as history and nothing reads them any more. The new key starts at version 1.
--   * The latest saved version of the old key is the one copied (DISTINCT ON ... ORDER BY version DESC).

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0872', true),
	set_config('bos.correlation_id', 'migration-0872:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
INSERT INTO "app"."settings" ("tenant_id", "organization_id", "key", "version", "value")
SELECT DISTINCT ON (s."tenant_id", s."organization_id")
	s."tenant_id",
	s."organization_id",
	'sales.default_schedule_by_kind',
	1,
	jsonb_build_object('goods', s."value", 'service', s."value", 'mixed', s."value")
  FROM "app"."settings" s
 WHERE s."key" = 'sales.default_schedule'
   AND jsonb_typeof(s."value") = 'array'
   AND NOT EXISTS (
		SELECT 1 FROM "app"."settings" n
		 WHERE n."tenant_id" = s."tenant_id" AND n."organization_id" = s."organization_id"
		   AND n."key" = 'sales.default_schedule_by_kind')
 ORDER BY s."tenant_id", s."organization_id", s."version" DESC;
