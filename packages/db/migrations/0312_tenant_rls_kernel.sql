-- 0312_tenant_rls_kernel: row-level security on the 40 kernel tables that existed before P7 (unit X-T06).
-- Each line turns row-level security on for one table and creates its one policy, tenant_isolation, through
-- app.enable_tenant_rls (0300). app.tenants is matched on its id column. No FORCE: the owner role, which runs
-- migrations and owns the definer functions, still sees every row. The system role (BYPASSRLS) is unaffected.
-- No row is changed. The last block gives three audit routines a tenant guard and takes tenant enumeration
-- away from the app role (RESOLUTIONS-R3 R-08; section 6d of the X-T06 spec).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.tenants', 'id');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.organizations');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.parties');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.idp_orgs');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.departments');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.users');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.user_roles');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.role_permissions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.role_permission_levels');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.authz_versions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.user_entities');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.access_revisions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.access_assignment_rules');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.access_assignment_handovers');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.settings');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.number_series');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.fx_rates');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.workflow_definitions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.workflow_versions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.approval_groups');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.approval_group_members');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.delegations');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.approval_requests');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.approval_steps');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.approval_actions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.documents');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.document_versions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.document_render_failures');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.logo_image_stats');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.idempotency_keys');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.notifications');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.outbox');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.test_memos');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.cost_centers');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.party_import_batches');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.company_bank_accounts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.expense_accounts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.verification_review_events');
--> statement-breakpoint
SELECT app.enable_tenant_rls('audit.audit_events');
--> statement-breakpoint
SELECT app.enable_tenant_rls('audit.chain_seals');
--> statement-breakpoint
-- R-08: the audit read path takes its tenant from the transaction, not only from the caller's argument.
-- Same columns and filters as 0001; now plpgsql so it can refuse, and pg_temp last in the search path (R27).
CREATE OR REPLACE FUNCTION "audit"."read_events"(
	p_tenant_id uuid, p_organization_id uuid, p_entity_type text, p_entity_id text,
	p_from timestamptz, p_to timestamptz, p_after_id bigint, p_lim integer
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
	SELECT e.*
	  FROM audit.audit_events e
	 WHERE e.tenant_id = p_tenant_id
	   AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
	   AND (p_entity_type IS NULL OR e.entity_type = p_entity_type)
	   AND (p_entity_id IS NULL OR e.entity_id = p_entity_id)
	   AND (p_from IS NULL OR e.occurred_at >= p_from)
	   AND (p_to IS NULL OR e.occurred_at < p_to)
	   AND (p_after_id IS NULL OR e.id > p_after_id)
	 ORDER BY e.id
	 LIMIT least(greatest(coalesce(p_lim, 50), 1), 500);
	RETURN;
END;
$$;
--> statement-breakpoint
-- R-08: verify_chain, copied from 0008 with the same guard (see the X-T06 spec, section 6d).
CREATE OR REPLACE FUNCTION "audit"."verify_chain"(p_tenant_id uuid, p_month date)
RETURNS TABLE (ok boolean, "rows" bigint, first_bad_seq bigint, reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, audit, app, pg_temp
AS $$
DECLARE
	v_guard_tenant uuid := nullif(current_setting('bos.tenant_id', true), '')::uuid;
	v_month date := date_trunc('month', p_month::timestamp)::date;
	v_prev bytea;
	v_expected_seq bigint := 1;
	v_count bigint := 0;
	v_bad bigint;
	v_reason text;
	v_hash bytea;
	v_seal audit.chain_seals%ROWTYPE;
	r audit.audit_events%ROWTYPE;
BEGIN
	IF v_guard_tenant IS NULL OR p_tenant_id IS NULL OR v_guard_tenant <> p_tenant_id THEN
		RAISE EXCEPTION 'audit: bos.tenant_id is not set or is not the tenant asked for'
			USING ERRCODE = 'insufficient_privilege';
	END IF;
	SELECT e.hash INTO v_prev
	  FROM audit.audit_events e
	 WHERE e.tenant_id = p_tenant_id AND e.chain_month < v_month
	 ORDER BY e.chain_month DESC, e.seq DESC
	 LIMIT 1;
	IF NOT FOUND THEN
		v_prev := '\x00'::bytea;
	END IF;

	FOR r IN
		SELECT * FROM audit.audit_events e
		 WHERE e.tenant_id = p_tenant_id AND e.chain_month = v_month
		 ORDER BY e.seq
	LOOP
		v_count := v_count + 1;
		IF v_bad IS NULL THEN
			IF r.seq <> v_expected_seq OR r.prev_hash IS DISTINCT FROM v_prev THEN
				v_bad := r.seq;
				v_reason := 'prev_hash_mismatch';
			ELSE
				-- An unknown version gives NULL, and IS DISTINCT FROM makes that a mismatch, not a pass.
				v_hash := CASE r.hash_version
					WHEN 1 THEN audit.event_hash(r.prev_hash, r.id, r.tenant_id, r.chain_month, r.seq,
						r.occurred_at, r.actor_kind, r.actor_id, r.action, r.entity_type, r.entity_id, r.before,
						r.after, r.meta, r.ip, r.user_agent, r.correlation_id)
					WHEN 2 THEN audit.event_hash_v2(r.prev_hash, r.id, r.tenant_id, r.organization_id,
						r.chain_month, r.seq, r.occurred_at, r.actor_kind, r.actor_id, r.action, r.entity_type,
						r.entity_id, r.before, r.after, r.meta, r.ip, r.user_agent, r.correlation_id)
				END;
				IF r.hash IS DISTINCT FROM v_hash THEN
					v_bad := r.seq;
					v_reason := 'hash_mismatch';
				END IF;
			END IF;
		END IF;
		v_prev := r.hash;
		v_expected_seq := r.seq + 1;
	END LOOP;

	-- The rows hold together; a sealed month must also still be exactly what was sealed. Without this, a
	-- deleted last row, or a whole month rehashed by a superuser, would still verify.
	IF v_bad IS NULL THEN
		SELECT * INTO v_seal
		  FROM audit.chain_seals s
		 WHERE s.tenant_id = p_tenant_id AND s.chain_month = v_month;
		IF FOUND THEN
			IF v_count <> v_seal.last_seq THEN
				v_bad := least(v_count, v_seal.last_seq) + 1;
				v_reason := 'seal_count_mismatch';
			ELSIF v_prev IS DISTINCT FROM v_seal.last_hash THEN
				v_bad := v_seal.last_seq;
				v_reason := 'seal_hash_mismatch';
			END IF;
		END IF;
	END IF;

	ok := v_bad IS NULL;
	"rows" := v_count;
	first_bad_seq := v_bad;
	reason := v_reason;
	RETURN NEXT;
END;
$$;
--> statement-breakpoint
-- R-08: seal, copied from 0008 with the same guard (see the X-T06 spec, section 6d).
CREATE OR REPLACE FUNCTION "audit"."seal"(p_tenant uuid, p_month date)
RETURNS TABLE (sealed boolean, last_seq bigint)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, audit, app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
	v_guard_tenant uuid := nullif(current_setting('bos.tenant_id', true), '')::uuid;
	-- Same normalisation as verify_chain and append (chain_month is the first day of the UTC month).
	v_month date := date_trunc('month', p_month::timestamp)::date;
	v_current date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
	v_ok boolean;
	v_bad bigint;
	v_reason text;
	v_last audit.audit_events%ROWTYPE;
	v_n bigint;
BEGIN
	IF v_guard_tenant IS NULL OR p_tenant IS NULL OR v_guard_tenant <> p_tenant THEN
		RAISE EXCEPTION 'audit: bos.tenant_id is not set or is not the tenant asked for'
			USING ERRCODE = 'insufficient_privilege';
	END IF;
	IF p_tenant IS NULL OR p_month IS NULL THEN
		RAISE EXCEPTION 'audit.seal: tenant and month are required';
	END IF;
	-- The current month is still being written, and a future month has nothing to seal yet.
	IF v_month >= v_current THEN
		RAISE EXCEPTION 'audit.seal: % is not a closed UTC month (current month is %)',
			to_char(v_month, 'YYYY-MM'), to_char(v_current, 'YYYY-MM');
	END IF;

	-- append()'s chain lock: waits for a writer still in flight, so verify and the tail read see one state.
	PERFORM pg_advisory_xact_lock(hashtextextended('audit.chain:' || p_tenant::text, 0));

	SELECT v.ok, v.first_bad_seq, v.reason INTO v_ok, v_bad, v_reason FROM audit.verify_chain(p_tenant, v_month) v;
	IF NOT v_ok THEN
		RAISE EXCEPTION 'audit.seal: chain of tenant % for % is broken at seq %; refusing to seal (%)',
			p_tenant, to_char(v_month, 'YYYY-MM'), v_bad, v_reason;
	END IF;

	SELECT * INTO v_last
	  FROM audit.audit_events e
	 WHERE e.tenant_id = p_tenant AND e.chain_month = v_month
	 ORDER BY e.seq DESC
	 LIMIT 1;
	IF NOT FOUND THEN
		sealed := false;
		last_seq := NULL;
		RETURN NEXT;
		RETURN;
	END IF;

	-- organization_id comes from the last row: chain_seals needs one, and the chain itself is tenant-wide.
	INSERT INTO audit.chain_seals AS s (tenant_id, organization_id, chain_month, last_seq, last_hash, sealed_at)
	VALUES (p_tenant, v_last.organization_id, v_month, v_last.seq, v_last.hash, now())
	ON CONFLICT DO NOTHING;
	GET DIAGNOSTICS v_n = ROW_COUNT;

	sealed := v_n = 1;
	last_seq := v_last.seq;
	RETURN NEXT;
END;
$$;
--> statement-breakpoint
-- R-08: tenant enumeration is global maintenance; the app role no longer calls it (the seal job lists tenants
-- through forEachTenant since X-T05). It stays owner-only.
REVOKE EXECUTE ON FUNCTION "audit"."tenants_with_rows"(date) FROM "bos_app";
