-- 0866_document_templates_default_rows: one published default quotation template per existing entity (unit C11),
-- named `Standard quotation`, on the layout the entity saved in `document.style` (else `banded`), with the blocks and
-- signature block of DEFAULT_QUOTATION_TEMPLATE_BLOCKS and DEFAULT_TEMPLATE_SIGNATURE_BLOCK
-- (packages/contracts/src/document-templates.ts; default-template-sql.test.ts keeps them equal). It prints exactly
-- what a quotation printed before templates.
--   * The term presets (quotation.term_presets) are not copied: they are starting texts a quotation copies into its
--     own fields, and the template prints those fields.
--   * created_by is NULL (the system made it). An entity created later has no row and renders with the built-in
--     template of the same content.
--   * Idempotent: an entity that already has a default quotation template is skipped.

SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0866', true),
	set_config('bos.correlation_id', 'migration-0866:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
INSERT INTO "app"."document_templates" ("tenant_id", "organization_id", "document_type", "name", "status", "layout", "blocks", "signature_block", "is_default", "published_at")
SELECT
	o."tenant_id",
	o."id",
	'quotation',
	'Standard quotation',
	'published',
	CASE WHEN saved."layout" IN ('banded', 'duo-cards', 'ledger', 'side-labels', 'tinted') THEN saved."layout" ELSE 'banded' END,
	'[{"key":"intro","title":"","body":"","shown":false},{"key":"line_table","title":"Items","body":"","shown":true},{"key":"totals","title":"Totals","body":"","shown":true},{"key":"scope","title":"Scope","body":"{{quotation.scope}}","shown":true},{"key":"assumptions","title":"Assumptions","body":"{{quotation.assumptions}}","shown":true},{"key":"exclusions","title":"Exclusions","body":"{{quotation.exclusions}}","shown":true},{"key":"delivery_timeline","title":"Delivery timeline","body":"{{quotation.delivery_timeline}}","shown":true},{"key":"terms_conditions","title":"Terms and conditions","body":"{{quotation.terms_and_conditions}}","shown":true},{"key":"payment_schedule","title":"Payment schedule","body":"","shown":true},{"key":"payment_terms","title":"Payment terms","body":"","shown":true},{"key":"signature","title":"Signature","body":"","shown":false}]'::jsonb,
	'{"companySignatoryLabel":"Authorised signatory","customerAcceptanceLabel":"Accepted by the customer","showDate":false,"showStamp":false}'::jsonb,
	true,
	now()
  FROM "app"."organizations" o
  LEFT JOIN LATERAL (
		SELECT s."value" ->> 'layout' AS "layout"
		  FROM "app"."settings" s
		 WHERE s."tenant_id" = o."tenant_id" AND s."organization_id" = o."id" AND s."key" = 'document.style'
		 ORDER BY s."version" DESC
		 LIMIT 1) saved ON true
 WHERE NOT EXISTS (
		SELECT 1 FROM "app"."document_templates" t
		 WHERE t."tenant_id" = o."tenant_id" AND t."organization_id" = o."id"
		   AND t."document_type" = 'quotation' AND t."is_default");
