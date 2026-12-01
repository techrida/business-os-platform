-- Freeze every decision input once a UAT waiver names its approval request. Keep the approved-waiver guard
-- of 0224 unchanged: approved waivers cannot be deleted or changed except for version and updated_at.
-- Replacing the function preserves the existing trigger.
CREATE OR REPLACE FUNCTION "app"."uat_waivers_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'UPDATE' AND OLD."approval_request_id" IS NOT NULL
	   AND (NEW."project_id", NEW."uat_session_id", NEW."reason", NEW."amount_npr", NEW."critical_count", NEW."approval_request_id", NEW."requested_by")
	       IS DISTINCT FROM (OLD."project_id", OLD."uat_session_id", OLD."reason", OLD."amount_npr", OLD."critical_count", OLD."approval_request_id", OLD."requested_by") THEN
		RAISE EXCEPTION 'uat waiver % has submitted decision inputs that cannot change', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_waivers_immutable_check';
	END IF;
	IF OLD."status" <> 'approved' THEN
		IF TG_OP = 'DELETE' THEN
			RETURN OLD;
		END IF;
		RETURN NEW;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'uat waiver % is approved and cannot be deleted', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_waivers_immutable_check';
	END IF;
	IF (to_jsonb(NEW) - ARRAY['version', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['version', 'updated_at']) THEN
		RAISE EXCEPTION 'uat waiver % is approved and immutable', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_waivers_immutable_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."uat_waivers_guard"() FROM PUBLIC;
