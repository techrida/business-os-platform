-- 0227_p5_timesheet_workflow: the two-stage timesheet approval (D-P5-11) and the billable side of labour (D-P5-07).
--
--   * approval_steps accepts the step kind 'fact_user': the person named by one of the request's facts (the
--     timesheet workflow's projectManagerUserId), falling back through an ordered list of roles. Like a
--     department_head step, the router resolves it when it plans, and the stored step keeps exactly one of user_id
--     (the person) and role_key (the fallback role), never a group. Both approval_steps_kind_check and
--     approval_steps_target_check change, NOT VALID then VALIDATE (the pattern of 0030). A partial index,
--     approval_steps_fact_user_idx, finds the fact_user steps that named a user.
--   * employee_cost_rates gains the billable rates, billable_hourly_rate and billable_daily_rate: what an hour (or a
--     day) of the person is billed at, NULL when no billable rate is set, never negative.
--   * timesheet_entries gains frozen_billable_rate and computed_billable_amount, set together and only on an
--     approved entry. The final approval freezes the billable hourly rate of the same rate card row it freezes the
--     cost rate from (NULL when that row has none, and then the amount is NULL too); the amount is
--     round(hours * frozen_billable_rate, 2) for a billable entry and 0 for a non-billable one. An approved entry
--     never changes, so neither do they.
--   * timesheet_entries_guard is 0224's function with those two columns added to the decision columns and the
--     billable rate added to the rate it checks on the final approval. Nothing else in it changes.
--   * v1 of the timesheet_entry workflow, published for every entity that has workflows and not yet this one: the
--     line manager (the head of the employee's department), then the project's Project Manager, each falling back to
--     the Operations Head and then Management, two different people.
--
-- Column names the audit trail redacts (apps/api/src/platform/audit/cost-redaction.ts, COST_COLUMNS_BY_TABLE), in
-- addition to 0224's: employee_cost_rates.billable_hourly_rate and billable_daily_rate (cost_rate.read);
-- timesheet_entries.frozen_billable_rate and computed_billable_amount (timesheet.cost.read).
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments. Names are mirrored in
-- src/schema/projects.ts and src/schema/approvals.ts.

-- set_config(..., true) lasts to the end of the migrator's transaction, so the workflow writes below are recorded as
-- system:migration-0227. bos.tenant_id and bos.organization_id are set per entity in the seed loop.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0227', true),
	set_config('bos.correlation_id', 'migration-0227:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true),
	set_config('lock_timeout', '5s', true);
--> statement-breakpoint

ALTER TABLE "app"."approval_steps" DROP CONSTRAINT "approval_steps_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."approval_steps" ADD CONSTRAINT "approval_steps_kind_check" CHECK ("kind" in ('role', 'group', 'user', 'department_head', 'fact_user')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "app"."approval_steps" VALIDATE CONSTRAINT "approval_steps_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."approval_steps" DROP CONSTRAINT "approval_steps_target_check";
--> statement-breakpoint
ALTER TABLE "app"."approval_steps" ADD CONSTRAINT "approval_steps_target_check" CHECK (
	("kind" = 'group') = ("group_id" IS NOT NULL)
	AND CASE "kind"
		WHEN 'role' THEN "role_key" IS NOT NULL AND "user_id" IS NULL
		WHEN 'user' THEN "user_id" IS NOT NULL AND "role_key" IS NULL
		WHEN 'group' THEN "role_key" IS NULL AND "user_id" IS NULL
		WHEN 'department_head' THEN ("role_key" IS NOT NULL) <> ("user_id" IS NOT NULL)
		WHEN 'fact_user' THEN ("role_key" IS NOT NULL) <> ("user_id" IS NOT NULL)
		ELSE false
	END
) NOT VALID;
--> statement-breakpoint
ALTER TABLE "app"."approval_steps" VALIDATE CONSTRAINT "approval_steps_target_check";
--> statement-breakpoint

-- The approval duty check (apps/api ApprovalsService.hasFactUserDuty): has any fact_user step of this entity named
-- this user? Runs on every inbox list and count of a caller without approvals.requests.act, so it reads this small
-- partial index rather than the entity's whole step history.
CREATE INDEX "approval_steps_fact_user_idx" ON "app"."approval_steps" ("tenant_id", "organization_id", "user_id")
	WHERE "kind" = 'fact_user';
--> statement-breakpoint

-- Billable rates (D-P5-07): NULL means no billable rate is set for the period of the row.
ALTER TABLE "app"."employee_cost_rates" ADD COLUMN "billable_hourly_rate" numeric(18, 6);
--> statement-breakpoint
ALTER TABLE "app"."employee_cost_rates" ADD COLUMN "billable_daily_rate" numeric(18, 6);
--> statement-breakpoint
ALTER TABLE "app"."employee_cost_rates" ADD CONSTRAINT "employee_cost_rates_billable_rates_check" CHECK (("billable_hourly_rate" IS NULL OR "billable_hourly_rate" >= 0) AND ("billable_daily_rate" IS NULL OR "billable_daily_rate" >= 0));
--> statement-breakpoint

-- The billable figures of an entry: both or neither, only on an approved entry, and the amount follows the rate.
ALTER TABLE "app"."timesheet_entries" ADD COLUMN "frozen_billable_rate" numeric(18, 6);
--> statement-breakpoint
ALTER TABLE "app"."timesheet_entries" ADD COLUMN "computed_billable_amount" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "app"."timesheet_entries" ADD CONSTRAINT "timesheet_entries_billable_fields_check" CHECK (("frozen_billable_rate" IS NULL) = ("computed_billable_amount" IS NULL));
--> statement-breakpoint
ALTER TABLE "app"."timesheet_entries" ADD CONSTRAINT "timesheet_entries_billable_frozen_check" CHECK ("frozen_billable_rate" IS NULL OR ("status" = 'approved' AND "frozen_billable_rate" >= 0 AND "computed_billable_amount" = CASE WHEN "billable" THEN round("hours" * "frozen_billable_rate", 2) ELSE 0 END));
--> statement-breakpoint

-- timesheet_entries (US-210, D-P5-07, D-P5-11, carry-forward 7): 0224's guard, plus the billable figures. They are
-- decision columns (written only by a move, like the cost figures), and the final approval must freeze the billable
-- hourly rate of the rate card row in force on work_date (NULL when that row has none).
CREATE OR REPLACE FUNCTION "app"."timesheet_entries_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_decision CONSTANT text[] := ARRAY['status', 'approval_request_id', 'submitted_at', 'line_manager_approved_at',
		'line_manager_approved_by', 'approved_at', 'approved_by', 'decision_reason', 'cost_rate_id', 'cost_currency',
		'frozen_cost_rate', 'computed_cost', 'frozen_billable_rate', 'computed_billable_amount', 'version', 'updated_at'];
	v_bookkeeping CONSTANT text[] := ARRAY['approval_request_id', 'version', 'updated_at'];
	v_rate_id uuid;
	v_rate numeric;
	v_billable_rate numeric;
	v_currency text;
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."status" NOT IN ('draft', 'submitted') THEN
			RAISE EXCEPTION 'a timesheet entry starts as a draft or submitted, not %', NEW."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'timesheet_entries_transition_check';
		END IF;
		RETURN NEW;
	END IF;
	IF OLD."status" = 'approved' THEN
		RAISE EXCEPTION 'timesheet entry % is approved and immutable', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'timesheet_entries_immutable_check';
	END IF;
	IF TG_OP = 'DELETE' THEN
		IF OLD."status" NOT IN ('draft', 'returned') THEN
			RAISE EXCEPTION 'timesheet entry % is % and cannot be deleted', OLD."id", OLD."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'timesheet_entries_locked_check';
		END IF;
		RETURN OLD;
	END IF;
	IF OLD."status" NOT IN ('draft', 'returned') AND (
		(to_jsonb(NEW) - v_decision) IS DISTINCT FROM (to_jsonb(OLD) - v_decision)
		OR (NEW."status" = OLD."status" AND (to_jsonb(NEW) - v_bookkeeping) IS DISTINCT FROM (to_jsonb(OLD) - v_bookkeeping))
	) THEN
		RAISE EXCEPTION 'timesheet entry % is % and locked', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'timesheet_entries_locked_check';
	END IF;
	IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
		(OLD."status" IN ('draft', 'returned') AND NEW."status" = 'submitted')
		OR (OLD."status" = 'submitted' AND NEW."status" IN ('line_manager_approved', 'returned', 'rejected'))
		OR (OLD."status" = 'line_manager_approved' AND NEW."status" IN ('approved', 'returned', 'rejected'))
	) THEN
		RAISE EXCEPTION 'timesheet entry %: % -> % is not an allowed move', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'timesheet_entries_transition_check';
	END IF;
	-- Which move may write which decision evidence (D-P5-11): the line manager's actor and time are set only by
	-- submitted -> line_manager_approved and are otherwise kept, except that a return or a resubmission may clear them
	-- (never replace them); the final approver's only by line_manager_approved -> approved; the submission time only by
	-- a move into submitted.
	IF (NEW."line_manager_approved_at", NEW."line_manager_approved_by") IS DISTINCT FROM (OLD."line_manager_approved_at", OLD."line_manager_approved_by")
	   AND NOT (
		(OLD."status" = 'submitted' AND NEW."status" = 'line_manager_approved')
		OR (NEW."status" IN ('returned', 'submitted') AND NEW."line_manager_approved_at" IS NULL AND NEW."line_manager_approved_by" IS NULL)
	) THEN
		RAISE EXCEPTION 'timesheet entry %: % -> % may not change the line manager''s decision', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'timesheet_entries_decision_check';
	END IF;
	IF (NEW."approved_at", NEW."approved_by") IS DISTINCT FROM (OLD."approved_at", OLD."approved_by")
	   AND NOT (OLD."status" = 'line_manager_approved' AND NEW."status" = 'approved') THEN
		RAISE EXCEPTION 'timesheet entry %: % -> % may not change the final approval', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'timesheet_entries_decision_check';
	END IF;
	IF NEW."submitted_at" IS DISTINCT FROM OLD."submitted_at"
	   AND NOT (OLD."status" IN ('draft', 'returned') AND NEW."status" = 'submitted') THEN
		RAISE EXCEPTION 'timesheet entry %: % -> % may not change the submission time', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'timesheet_entries_decision_check';
	END IF;
	IF NEW."status" = 'approved' THEN
		SELECT r."id", r."hourly_rate", r."billable_hourly_rate", r."currency" INTO v_rate_id, v_rate, v_billable_rate, v_currency
		  FROM "app"."employee_cost_rates" r
		 WHERE r."tenant_id" = NEW."tenant_id" AND r."organization_id" = NEW."organization_id"
		   AND r."user_id" = NEW."user_id" AND r."effective_from" <= NEW."work_date"
		   AND (r."effective_to" IS NULL OR r."effective_to" >= NEW."work_date")
		 ORDER BY r."effective_from" DESC
		 LIMIT 1
		 FOR SHARE;
		IF v_rate_id IS NULL OR NEW."cost_rate_id" IS DISTINCT FROM v_rate_id
		   OR NEW."frozen_cost_rate" IS DISTINCT FROM v_rate OR NEW."cost_currency" IS DISTINCT FROM v_currency
		   OR NEW."frozen_billable_rate" IS DISTINCT FROM v_billable_rate THEN
			RAISE EXCEPTION 'timesheet entry % must freeze the rate in force on % (rate card row %)', OLD."id", NEW."work_date", COALESCE(v_rate_id::text, 'none')
				USING ERRCODE = 'check_violation', CONSTRAINT = 'timesheet_entries_cost_rate_check';
		END IF;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."timesheet_entries_guard"() FROM PUBLIC;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------------------------
-- Approval workflow: v1 of timesheet_entry (D-P5-11), a word-for-word copy of its P5_WORKFLOW_SEEDS entry in
-- apps/api/src/modules/access-settings/access-catalogue.ts. Per entity, like every workflow (ADR 0027), and only for
-- an entity that already has workflows (one the seed or the API set up); an entity that already has the workflow is
-- left alone, so running it again changes nothing. tools/seed-zitadel/src/p5-migration-parity.test.ts pins this spec
-- to the seed's copy (which apps/api's workflow-seed-parity test pins to the API's).
-- ---------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  target record;
  seed record;
  definition_id uuid;
  version_id uuid;
BEGIN
  FOR seed IN
    SELECT * FROM (VALUES
      (1, 'timesheet_entry', 'Timesheet entry', '{
  "documentType": "timesheet_entry",
  "steps": [
    {
      "id": "line_manager",
      "kind": "department_head",
      "fallbackRoles": [
        "operations_head",
        "management"
      ],
      "reason": "Line manager approval: the head of the employee''s department"
    },
    {
      "id": "project_manager",
      "kind": "fact_user",
      "fact": "projectManagerUserId",
      "fallbackRoles": [
        "operations_head",
        "management"
      ],
      "reason": "Project Manager approval of time logged on the project"
    }
  ],
  "rules": [],
  "distinctApprovers": true,
  "sla": {
    "remindAfterHours": 24,
    "escalateAfterHours": 72,
    "escalateTo": {
      "role": "operations_head"
    }
  }
}'::jsonb)
    ) AS seeds(ord, key, name, spec)
    ORDER BY ord
  LOOP
    FOR target IN
      SELECT DISTINCT wd.tenant_id, wd.organization_id
      FROM app.workflow_definitions wd
      WHERE NOT EXISTS (
        SELECT 1 FROM app.workflow_definitions p5
        WHERE p5.tenant_id = wd.tenant_id
          AND p5.organization_id = wd.organization_id
          AND (p5.document_type = seed.key OR p5.key = seed.key)
      )
      ORDER BY wd.tenant_id, wd.organization_id
    LOOP
      PERFORM set_config('bos.tenant_id', target.tenant_id::text, true);
      PERFORM set_config('bos.organization_id', target.organization_id::text, true);

      INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
      VALUES (target.tenant_id, target.organization_id, seed.key, seed.name, seed.key)
      RETURNING id INTO definition_id;

      INSERT INTO app.workflow_versions
        (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
      VALUES (target.tenant_id, target.organization_id, definition_id, 1, 'published', seed.spec, now(), NULL)
      RETURNING id INTO version_id;

      UPDATE app.workflow_definitions SET current_version_id = version_id WHERE id = definition_id;
    END LOOP;
  END LOOP;
END $$;
