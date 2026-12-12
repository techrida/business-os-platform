-- 0915_report_view_approval_aging: the "Approvals waiting" section of the Commercial dashboard (US-133, unit C04).
-- No stored data. security_invoker: the reader's privileges and row rules on the base tables apply. One row per
-- pending approval request at its current step: who the step waits on, since when, and the request's NPR amount
-- when its facts carry one. The index on approval_requests (tenant, organization, status, submitted_at) already
-- exists (0061), so none is added here.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE VIEW "app"."rpt_approval_aging" WITH (security_invoker = true) AS
SELECT
	r."tenant_id",
	r."organization_id",
	r."id" AS "request_id",
	r."document_type",
	r."document_number",
	r."current_seq",
	CASE WHEN s."user_id" IS NOT NULL THEN 'user' WHEN s."group_id" IS NOT NULL THEN 'group' ELSE 'role' END AS "target_kind",
	coalesce(u."display_name", g."name", s."role_key", '') AS "target",
	r."requester_user_id",
	coalesce(s."activated_at", r."submitted_at") AS "waiting_since",
	round(extract(epoch FROM (now() - coalesce(s."activated_at", r."submitted_at"))) / 3600, 2)::numeric(10,2) AS "hours_waiting",
	CASE WHEN (r."facts" ->> 'amountNpr') ~ '^-?[0-9]{1,16}(\.[0-9]{1,2})?$' THEN (r."facts" ->> 'amountNpr')::numeric(18,2) END AS "amount_npr"
FROM "app"."approval_requests" r
JOIN "app"."approval_steps" s
	ON s."tenant_id" = r."tenant_id" AND s."organization_id" = r."organization_id" AND s."request_id" = r."id" AND s."seq" = r."current_seq"
LEFT JOIN "app"."users" u
	ON u."tenant_id" = s."tenant_id" AND u."id" = s."user_id"
LEFT JOIN "app"."approval_groups" g
	ON g."tenant_id" = s."tenant_id" AND g."organization_id" = s."organization_id" AND g."id" = s."group_id"
WHERE r."status" = 'pending';
