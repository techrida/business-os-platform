-- 0460_performance_review_freeze (P7 unit H26): a finalised performance review is frozen. Three guards refuse any
-- change to a finalised review, its parts and its goals, from any session. Two writes stay allowed on the parts of
-- a finalised review: HR's addendum (insert, and edits while still a draft), and the retention purge, which sets
-- answers to NULL and answers_purged_at to a time and changes nothing else but updated_at. No table changes.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE FUNCTION "app"."performance_reviews_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF OLD."status" = 'finalised' THEN
		RAISE EXCEPTION 'performance review % is finalised and cannot change', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'performance_reviews_finalised_check';
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."performance_reviews_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "performance_reviews_guard" BEFORE UPDATE OR DELETE ON "app"."performance_reviews"
FOR EACH ROW EXECUTE FUNCTION "app"."performance_reviews_guard"();
--> statement-breakpoint
CREATE FUNCTION "app"."performance_review_parts_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_purge CONSTANT text[] := ARRAY['answers', 'answers_purged_at', 'updated_at'];
	v_review_id uuid;
	v_status text;
BEGIN
	IF TG_OP = 'DELETE' THEN
		v_review_id := OLD."review_id";
	ELSE
		v_review_id := NEW."review_id";
	END IF;
	SELECT r."status" INTO v_status
	  FROM "app"."performance_reviews" r
	 WHERE r."id" = v_review_id;
	IF v_status IS DISTINCT FROM 'finalised' THEN
		IF TG_OP = 'DELETE' THEN
			RETURN OLD;
		END IF;
		RETURN NEW;
	END IF;
	IF TG_OP = 'INSERT' AND NEW."part_kind" = 'addendum' THEN
		RETURN NEW;
	END IF;
	IF TG_OP = 'UPDATE' AND OLD."part_kind" = 'addendum' AND OLD."status" = 'draft'
	   AND NEW."part_kind" = 'addendum' AND NEW."review_id" = OLD."review_id"
	   AND NEW."author_employee_id" = OLD."author_employee_id" THEN
		RETURN NEW;
	END IF;
	IF TG_OP = 'UPDATE' AND NEW."answers" IS NULL AND NEW."answers_purged_at" IS NOT NULL
	   AND (to_jsonb(NEW) - v_purge) = (to_jsonb(OLD) - v_purge) THEN
		RETURN NEW;
	END IF;
	RAISE EXCEPTION 'performance review % is finalised; only an addendum or the retention purge may change its parts', v_review_id
		USING ERRCODE = 'check_violation', CONSTRAINT = 'performance_review_parts_finalised_check';
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."performance_review_parts_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "performance_review_parts_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."performance_review_parts"
FOR EACH ROW EXECUTE FUNCTION "app"."performance_review_parts_guard"();
--> statement-breakpoint
CREATE FUNCTION "app"."performance_goals_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_review_id uuid;
	v_status text;
BEGIN
	IF TG_OP = 'DELETE' THEN
		v_review_id := OLD."review_id";
	ELSE
		v_review_id := NEW."review_id";
	END IF;
	SELECT r."status" INTO v_status
	  FROM "app"."performance_reviews" r
	 WHERE r."id" = v_review_id;
	IF v_status = 'finalised' THEN
		RAISE EXCEPTION 'performance review % is finalised; its goals cannot change', v_review_id
			USING ERRCODE = 'check_violation', CONSTRAINT = 'performance_goals_finalised_check';
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."performance_goals_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "performance_goals_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."performance_goals"
FOR EACH ROW EXECUTE FUNCTION "app"."performance_goals_guard"();
