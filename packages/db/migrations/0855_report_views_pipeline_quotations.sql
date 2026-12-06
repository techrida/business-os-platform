-- 0855_report_views_pipeline_quotations: two reporting views for the Commercial dashboard (US-133, unit C03).
-- No stored data. security_invoker: the reader's own privileges and row rules on the base tables apply.
-- rpt_pipeline: one row per opportunity with its lead's source and the days since it entered its current stage
-- (the latest stage-history move into that stage, else its creation), in Kathmandu days.
-- rpt_quotations: one row per quotation with its current version's status, amounts and days to expiry.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE VIEW "app"."rpt_pipeline" WITH (security_invoker = true) AS
SELECT
	o."tenant_id",
	o."organization_id",
	o."id" AS "opportunity_id",
	o."stage",
	o."owner_user_id",
	o."department_id",
	o."currency",
	o."value",
	date_trunc('month', o."expected_close")::date AS "expected_close_month",
	l."source",
	((now() AT TIME ZONE 'Asia/Kathmandu')::date - (coalesce(h."entered_at", o."created_at") AT TIME ZONE 'Asia/Kathmandu')::date) AS "days_in_stage"
FROM "app"."opportunities" o
LEFT JOIN "app"."leads" l
	ON l."tenant_id" = o."tenant_id" AND l."organization_id" = o."organization_id" AND l."id" = o."lead_id"
LEFT JOIN LATERAL (
	SELECT max(s."created_at") AS "entered_at"
	FROM "app"."opportunity_stage_history" s
	WHERE s."tenant_id" = o."tenant_id" AND s."organization_id" = o."organization_id"
		AND s."opportunity_id" = o."id" AND s."to_stage" = o."stage"
) h ON true;
--> statement-breakpoint
CREATE VIEW "app"."rpt_quotations" WITH (security_invoker = true) AS
SELECT
	q."tenant_id",
	q."organization_id",
	q."id" AS "quotation_id",
	q."number",
	v."status",
	q."owner_user_id",
	q."department_id",
	v."currency",
	v."total",
	v."amount_npr",
	v."issue_date",
	v."valid_until",
	(v."valid_until" - (now() AT TIME ZONE 'Asia/Kathmandu')::date) AS "days_to_expiry"
FROM "app"."quotations" q
JOIN "app"."quotation_versions" v
	ON v."tenant_id" = q."tenant_id" AND v."organization_id" = q."organization_id" AND v."id" = q."current_version_id";
