-- 0305_audit_search (unit X-S01): search the audit trail by person and action, page both ways by id, and list the
-- action names, for the audit API. bos_app still has no right on audit.audit_events; it reads through these two
-- SECURITY DEFINER functions. Each refuses (insufficient_privilege) unless bos.tenant_id, set by the calling
-- transaction, equals its tenant argument: the owner's rights never reach another tenant's rows.
CREATE INDEX "audit_events_tenant_actor_occurred_idx" ON "audit"."audit_events" USING btree ("tenant_id","actor_id","occurred_at" DESC);
--> statement-breakpoint
CREATE INDEX "audit_events_tenant_action_occurred_idx" ON "audit"."audit_events" USING btree ("tenant_id","action","occurred_at" DESC);
--> statement-breakpoint
CREATE FUNCTION "audit"."search_events"(
	p_tenant_id uuid, p_organization_id uuid, p_entity_type text, p_entity_id text, p_actor_id text, p_action text,
	p_from timestamptz, p_to timestamptz, p_before_id bigint, p_after_id bigint, p_lim integer
) RETURNS SETOF "audit"."audit_events"
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, audit, app, pg_temp
AS $$
DECLARE
	v_tenant uuid := nullif(current_setting('bos.tenant_id', true), '')::uuid;
BEGIN
	IF v_tenant IS NULL OR p_tenant_id IS NULL OR v_tenant <> p_tenant_id THEN
		RAISE EXCEPTION 'audit: bos.tenant_id is not set or is not the tenant asked for'
			USING ERRCODE = 'insufficient_privilege';
	END IF;
	RETURN QUERY
	(
		SELECT e.*
		  FROM audit.audit_events e
		 WHERE p_before_id IS NULL
		   AND e.tenant_id = p_tenant_id
		   AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
		   AND (p_entity_type IS NULL OR e.entity_type = p_entity_type)
		   AND (p_entity_id IS NULL OR e.entity_id = p_entity_id)
		   AND (p_actor_id IS NULL OR e.actor_id = p_actor_id)
		   AND (p_action IS NULL OR e.action = p_action)
		   AND (p_from IS NULL OR e.occurred_at >= p_from)
		   AND (p_to IS NULL OR e.occurred_at < p_to)
		   AND (p_after_id IS NULL OR e.id > p_after_id)
		 ORDER BY e.id
		 LIMIT least(greatest(coalesce(p_lim, 50), 1), 500)
	)
	UNION ALL
	(
		SELECT e.*
		  FROM audit.audit_events e
		 WHERE p_before_id IS NOT NULL
		   AND e.id < p_before_id
		   AND e.tenant_id = p_tenant_id
		   AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
		   AND (p_entity_type IS NULL OR e.entity_type = p_entity_type)
		   AND (p_entity_id IS NULL OR e.entity_id = p_entity_id)
		   AND (p_actor_id IS NULL OR e.actor_id = p_actor_id)
		   AND (p_action IS NULL OR e.action = p_action)
		   AND (p_from IS NULL OR e.occurred_at >= p_from)
		   AND (p_to IS NULL OR e.occurred_at < p_to)
		   AND (p_after_id IS NULL OR e.id > p_after_id)
		 ORDER BY e.id DESC
		 LIMIT least(greatest(coalesce(p_lim, 50), 1), 500)
	);
	RETURN;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "audit"."search_events"(uuid, uuid, text, text, text, text, timestamptz, timestamptz, bigint, bigint, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "audit"."search_events"(uuid, uuid, text, text, text, text, timestamptz, timestamptz, bigint, bigint, integer) TO "bos_app";
--> statement-breakpoint
CREATE FUNCTION "audit"."list_actions"(p_tenant_id uuid, p_organization_id uuid) RETURNS SETOF text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, audit, app, pg_temp
AS $$
DECLARE
	v_tenant uuid := nullif(current_setting('bos.tenant_id', true), '')::uuid;
BEGIN
	IF v_tenant IS NULL OR p_tenant_id IS NULL OR v_tenant <> p_tenant_id THEN
		RAISE EXCEPTION 'audit: bos.tenant_id is not set or is not the tenant asked for'
			USING ERRCODE = 'insufficient_privilege';
	END IF;
	RETURN QUERY
	WITH RECURSIVE a(action) AS (
		SELECT min(e.action)
		  FROM audit.audit_events e
		 WHERE e.tenant_id = p_tenant_id
		   AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
		UNION ALL
		SELECT (
			SELECT min(e.action)
			  FROM audit.audit_events e
			 WHERE e.tenant_id = p_tenant_id
			   AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
			   AND e.action > a.action
		)
		  FROM a
		 WHERE a.action IS NOT NULL
	)
	SELECT a.action FROM a WHERE a.action IS NOT NULL ORDER BY a.action;
	RETURN;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "audit"."list_actions"(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "audit"."list_actions"(uuid, uuid) TO "bos_app";
