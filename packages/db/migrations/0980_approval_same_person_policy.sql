-- Preserve the decision backstop except when an administrator explicitly disables the tenant-wide rule.
CREATE OR REPLACE FUNCTION "app"."approval_actions_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_sod uuid[];
	v_tenant uuid;
	v_enforce jsonb;
BEGIN
	IF NEW."action" NOT IN ('approve', 'return', 'reject') THEN
		RETURN NEW;
	END IF;
	SELECT r."sod_user_ids", r."tenant_id" INTO v_sod, v_tenant FROM "app"."approval_requests" r WHERE r."id" = NEW."request_id";
	IF NOT FOUND THEN
		RAISE EXCEPTION 'approval request % not found for a % action', NEW."request_id", NEW."action"
			USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'approval_actions_request_id_fk';
	END IF;
	-- Same tenant-wide policy as the approval service; only explicit false disables the block.
	SELECT s.value INTO v_enforce FROM app.settings s
	  JOIN app.organizations o ON o.tenant_id = s.tenant_id AND o.id = s.organization_id
	  WHERE s.tenant_id = v_tenant AND o.is_default AND s.key = 'approvals.enforce_same_person_block'
	  ORDER BY s.version DESC LIMIT 1;
	IF v_enforce = 'false'::jsonb THEN
		RETURN NEW;
	END IF;
	-- A NULL on_behalf_of_user_id gives NULL here, which IF treats as false.
	IF NEW."actor_user_id" = ANY (v_sod) OR NEW."on_behalf_of_user_id" = ANY (v_sod) THEN
		RAISE EXCEPTION 'separation of duties: user % may not % approval request % (listed in sod_user_ids)',
			CASE WHEN NEW."actor_user_id" = ANY (v_sod) THEN NEW."actor_user_id" ELSE NEW."on_behalf_of_user_id" END,
			NEW."action", NEW."request_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'approval_actions_sod_check';
	END IF;
	RETURN NEW;
END;
$$;
