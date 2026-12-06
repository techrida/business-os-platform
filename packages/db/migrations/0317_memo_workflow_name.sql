-- 0317_memo_workflow_name: the memo approval route is shown as "Memo approval" (unit X-C28, follow-up memos#5).
-- Data only. The key and document type stay 'test_memo': it is the live memo route. Only a definition that still
-- carries the seeded name is renamed; a name someone changed is kept. Running it again changes nothing.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0317', true),
	set_config('bos.correlation_id', 'migration-0317:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
UPDATE "app"."workflow_definitions"
SET "name" = 'Memo approval'
WHERE "key" = 'test_memo' AND "name" = 'Test memo approval';
