-- 0860_quotation_terms_facts (unit C09, US-126): the non-standard-terms facts of a quotation version.
--   * non_standard_terms is the author's tick; non_standard_terms_note says what is different (required when
--     ticked); terms_deviation is what the server detected (TermsDeviation of @bos/contracts).
--   * The three are material from calc_version 2 on: they enter content_sha256 only for versions written with
--     calc_version >= 2, so versions approved before keep their hash.
--   * They are not in quotation_versions_guard (0016/0047); a separate trigger freezes them, as 0046 does for
--     document_style (CH-40).
--

ALTER TABLE "app"."quotation_versions" ADD COLUMN "non_standard_terms" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD COLUMN "non_standard_terms_note" text;
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD COLUMN "terms_deviation" jsonb;
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD CONSTRAINT "quotation_versions_non_standard_terms_note_check" CHECK (NOT "non_standard_terms" OR btrim(coalesce("non_standard_terms_note", '')) <> '');
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD CONSTRAINT "quotation_versions_terms_deviation_check" CHECK ("terms_deviation" IS NULL OR jsonb_typeof("terms_deviation") = 'object');
--> statement-breakpoint

CREATE FUNCTION "app"."quotation_versions_terms_facts_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF OLD."status" IN ('draft', 'returned') THEN
		RETURN NEW;
	END IF;
	-- frozen:
	IF OLD."non_standard_terms" IS DISTINCT FROM NEW."non_standard_terms"
		OR OLD."non_standard_terms_note" IS DISTINCT FROM NEW."non_standard_terms_note"
		OR OLD."terms_deviation" IS DISTINCT FROM NEW."terms_deviation" THEN
		RAISE EXCEPTION 'quotation version %: the terms facts are frozen once it leaves draft or returned', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'quotation_versions_terms_facts_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint

REVOKE EXECUTE ON FUNCTION "app"."quotation_versions_terms_facts_guard"() FROM PUBLIC;
--> statement-breakpoint

CREATE TRIGGER "quotation_versions_terms_facts_guard" BEFORE UPDATE ON "app"."quotation_versions"
FOR EACH ROW EXECUTE FUNCTION "app"."quotation_versions_terms_facts_guard"();
