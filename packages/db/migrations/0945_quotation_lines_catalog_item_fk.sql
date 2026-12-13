-- 0945_quotation_lines_catalog_item_fk: quotation lines may name only a real catalogue item (unit C13, US-119).
-- Until now catalog_item_id had no foreign key and the API accepted any UUID. The key is added NOT VALID, so it
-- guards every new and changed line at once; it is validated only when no existing line names a missing item.
-- Lines that do are left as they are: lines of a submitted version are frozen (quotation_children_guard) and their
-- catalog_item_id is part of the approved content hash, so they cannot be cleaned. Not destructive.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."quotation_lines" ADD CONSTRAINT "quotation_lines_catalog_item_fk" FOREIGN KEY ("tenant_id", "catalog_item_id") REFERENCES "app"."catalog_items"("tenant_id", "id") NOT VALID;
--> statement-breakpoint
DO $$
DECLARE
	v_dangling bigint;
BEGIN
	SELECT count(*) INTO v_dangling
	  FROM "app"."quotation_lines" l
	 WHERE l."catalog_item_id" IS NOT NULL
	   AND NOT EXISTS (
		SELECT 1 FROM "app"."catalog_items" c WHERE c."tenant_id" = l."tenant_id" AND c."id" = l."catalog_item_id"
	   );
	IF v_dangling = 0 THEN
		ALTER TABLE "app"."quotation_lines" VALIDATE CONSTRAINT "quotation_lines_catalog_item_fk";
	ELSE
		RAISE NOTICE 'quotation_lines_catalog_item_fk left NOT VALID: % line(s) name a catalogue item that does not exist', v_dangling;
	END IF;
END
$$;
