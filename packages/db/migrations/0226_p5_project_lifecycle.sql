-- 0226_p5_project_lifecycle: the eight project statuses of the BRD (D-P5-02 a; P5-U3 lead decision, 2026-12-01),
-- the plan version an approved change request bumps, and project cancellation through an approved request.
--
-- 0224 shipped five statuses (draft, planned, active, on_hold, completed) and let an active project complete
-- directly. The BRD has eight: draft, planned, active, on_hold, awaiting_customer, uat, completed and cancelled.
-- Completed stays the one terminal success state and is now reached only from UAT, through the same closure gate
-- (all five closure checklist rows done or waived, no open critical UAT observation); cancelled is terminal too. The
-- moves (PROJECT_STATUS_TRANSITIONS in packages/contracts):
--   draft -> planned; planned -> active | on_hold; active -> on_hold | awaiting_customer | uat;
--   on_hold -> active; awaiting_customer -> active; uat -> active (revert) | completed;
--   draft | planned | active | on_hold | awaiting_customer -> cancelled.
-- Every move into Active still needs an approved baseline budget (D-P5-10), and every status that is reached only
-- through Active (awaiting_customer, uat, completed) keeps baseline_budget_approved_at (projects_active_budget_check).
--
-- A cancelled project carries when, why and the approval request that cancelled it (projects_cancelled_check). The
-- request is entity-owned like the project (projects_cancel_approval_request_fk, ADR 0027). A cancelled row that
-- still has held_at is refused (projects_hold_check, 0224); the API clears held_at and hold_reason in the UPDATE that
-- cancels an On hold project (X1).
--
-- plan_version starts at 1 and is bumped by the API (the lifecycle service) when an approved change request changes
-- the plan.
--
-- The lock order of 0224 is unchanged: projects_guard reads the closure checklist and the UAT observations with plain
-- reads, exactly as before, only now on uat -> completed. Forward only. Runs as bos_owner, split at the breakpoint
-- comments. Names are mirrored in src/schema/projects.ts.

-- 1. The eight statuses.
ALTER TABLE "app"."projects" DROP CONSTRAINT "projects_status_check";
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_status_check" CHECK ("status" in ('draft', 'planned', 'active', 'on_hold', 'awaiting_customer', 'uat', 'completed', 'cancelled'));
--> statement-breakpoint

-- 2. The plan version and the cancellation columns.
ALTER TABLE "app"."projects" ADD COLUMN "plan_version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD COLUMN "cancelled_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD COLUMN "cancel_reason" text;
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD COLUMN "cancel_approval_request_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_plan_version_check" CHECK ("plan_version" >= 1);
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_cancel_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "cancel_approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL) AND ("status" <> 'cancelled' OR (COALESCE(length(btrim("cancel_reason")), 0) > 0 AND "cancel_approval_request_id" IS NOT NULL)));
--> statement-breakpoint

-- 3. Every status reached only through Active keeps the approved baseline (D-P5-10).
ALTER TABLE "app"."projects" DROP CONSTRAINT "projects_active_budget_check";
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_active_budget_check" CHECK ("status" NOT IN ('active', 'awaiting_customer', 'uat', 'completed') OR "baseline_budget_approved_at" IS NOT NULL);
--> statement-breakpoint

-- 4. projects_guard with the eight-status move table. As in 0224: a project starts as a Draft (D-P5-01); every move
-- into Active needs an approved baseline budget (D-P5-10); Completed (now only from UAT) needs all five closure
-- checklist rows done or waived (D-P5-02) and no open critical UAT observation in any session of the project
-- (D-P5-12). The serialisation argument of 0224 holds unchanged: the UPDATE holds the project row, every checklist
-- write and every observation write that makes a blocker takes it FOR NO KEY UPDATE first, and the two reads below
-- are plain reads that take no child row lock. Completed and Cancelled are terminal. The trigger of 0224 calls this
-- function by name, so replacing the function is enough.
CREATE OR REPLACE FUNCTION "app"."projects_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_closed integer;
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."status" <> 'draft' THEN
			RAISE EXCEPTION 'a project starts as a draft, not %', NEW."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'projects_transition_check';
		END IF;
		RETURN NEW;
	END IF;
	IF NEW."status" IS DISTINCT FROM OLD."status" THEN
		IF NOT (
			(OLD."status" = 'draft' AND NEW."status" IN ('planned', 'cancelled'))
			OR (OLD."status" = 'planned' AND NEW."status" IN ('active', 'on_hold', 'cancelled'))
			OR (OLD."status" = 'active' AND NEW."status" IN ('on_hold', 'awaiting_customer', 'uat', 'cancelled'))
			OR (OLD."status" = 'on_hold' AND NEW."status" IN ('active', 'cancelled'))
			OR (OLD."status" = 'awaiting_customer' AND NEW."status" IN ('active', 'cancelled'))
			OR (OLD."status" = 'uat' AND NEW."status" IN ('active', 'completed'))
		) THEN
			RAISE EXCEPTION 'project %: % -> % is not an allowed move', OLD."id", OLD."status", NEW."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'projects_transition_check';
		END IF;
		IF NEW."status" = 'active' AND NOT EXISTS (
			SELECT 1 FROM "app"."project_budgets" b
			 WHERE b."tenant_id" = NEW."tenant_id" AND b."organization_id" = NEW."organization_id"
			   AND b."project_id" = NEW."id" AND b."kind" = 'baseline' AND b."status" IN ('approved', 'superseded')
		) THEN
			RAISE EXCEPTION 'project % has no approved baseline budget and cannot become active', NEW."id"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'projects_activation_check';
		END IF;
		IF NEW."status" = 'completed' THEN
			SELECT count(*) INTO v_closed FROM "app"."project_closure_checklists" c
			 WHERE c."tenant_id" = NEW."tenant_id" AND c."organization_id" = NEW."organization_id"
			   AND c."project_id" = NEW."id" AND c."state" IN ('done', 'waived');
			IF v_closed < 5 THEN
				RAISE EXCEPTION 'project %: % of the 5 closure checklist items are done or waived', NEW."id", v_closed
					USING ERRCODE = 'check_violation', CONSTRAINT = 'projects_closure_check';
			END IF;
			IF EXISTS (
				SELECT 1 FROM "app"."uat_sessions" s
				  JOIN "app"."uat_observations" o
				    ON o."tenant_id" = s."tenant_id" AND o."organization_id" = s."organization_id" AND o."uat_session_id" = s."id"
				 WHERE s."tenant_id" = NEW."tenant_id" AND s."organization_id" = NEW."organization_id" AND s."project_id" = NEW."id"
				   AND o."severity" = 'critical' AND o."status" = 'open'
			) THEN
				RAISE EXCEPTION 'project % has an open critical UAT observation and cannot be completed', NEW."id"
					USING ERRCODE = 'check_violation', CONSTRAINT = 'projects_uat_blocker_check';
			END IF;
		END IF;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."projects_guard"() FROM PUBLIC;
--> statement-breakpoint

-- 5. Like project_budgets_approval (0224): at commit, a cancelled project names its approval evidence, the approved
-- project_cancellation request of the same tenant and entity for this very project (locked with the read). The
-- binding never changes after: an approved project_cancellation request never leaves approved, changes its document
-- or its facts (section 6), and a cancelled project is terminal (projects_guard). Lock order: the UPDATE already
-- holds the project row and the request is share-locked only at commit; the approval subject cancels the project
-- inside the decision transaction that already holds the request row, so it never waits on itself.
CREATE FUNCTION "app"."projects_cancel_approval"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_type text;
	v_document uuid;
	v_status text;
BEGIN
	SELECT r."document_type", r."document_id", r."status"
	  INTO v_type, v_document, v_status
	  FROM "app"."approval_requests" r
	 WHERE r."tenant_id" = NEW."tenant_id" AND r."organization_id" = NEW."organization_id" AND r."id" = NEW."cancel_approval_request_id"
	 FOR SHARE;
	IF v_type IS DISTINCT FROM 'project_cancellation' OR v_document IS DISTINCT FROM NEW."id" OR v_status IS DISTINCT FROM 'approved' THEN
		RAISE EXCEPTION 'project % is cancelled on approval request %, which is not an approved project_cancellation request for it', NEW."id", NEW."cancel_approval_request_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'projects_cancel_approval_check';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."projects_cancel_approval"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "projects_cancel_approval" AFTER UPDATE ON "app"."projects"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW."status" = 'cancelled')
EXECUTE FUNCTION "app"."projects_cancel_approval"();
--> statement-breakpoint

-- 6. An approved project_cancellation request is frozen like an approved uat_waiver or project_budget request: it
-- never leaves approved, changes the project it decided or its facts, and is never deleted, so a cancelled project
-- stays backed by it. The function of 0224 is generic (the error names approval_requests_<document type>
-- _immutable_check); only the trigger's WHEN clause widens.
DROP TRIGGER "approval_requests_p5_decision_guard" ON "app"."approval_requests";
--> statement-breakpoint
CREATE TRIGGER "approval_requests_p5_decision_guard" BEFORE UPDATE OR DELETE ON "app"."approval_requests"
FOR EACH ROW WHEN (OLD."document_type" IN ('uat_waiver', 'project_budget', 'project_cancellation') AND OLD."status" = 'approved')
EXECUTE FUNCTION "app"."approval_requests_p5_decision_guard"();
--> statement-breakpoint

-- set_config(..., true) lasts to the end of the migrator's transaction, so the workflow writes below are recorded as
-- system:migration-0226. On a database that ran 0224 in an earlier transaction nothing else sets the actor.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0226', true),
	set_config('bos.correlation_id', 'migration-0226:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true),
	set_config('lock_timeout', '5s', true);
--> statement-breakpoint

-- 7. Approval workflow: v1 of project_cancellation, a word-for-word copy of its entry in P5_WORKFLOW_SEEDS
-- (apps/api/src/modules/access-settings/access-catalogue.ts). Management approves every cancellation; there are no
-- amount rules (facts: projectId, requesterIsFounder). Seeded as 0224 seeds: per entity (ADR 0027), only for an entity
-- that already has workflows, and an entity that already has the workflow is left alone, so running it again changes
-- nothing. tools/seed-zitadel/src/p5-migration-parity.test.ts pins this spec to the seed's copy.
DO $$
DECLARE
  target record;
  seed record;
  definition_id uuid;
  version_id uuid;
BEGIN
  FOR seed IN
    SELECT * FROM (VALUES
      (1, 'project_cancellation', 'Project cancellation', '{
  "documentType": "project_cancellation",
  "steps": [
    {
      "id": "management",
      "kind": "role",
      "role": "management",
      "reason": "Base route: Management approves every project cancellation"
    }
  ],
  "rules": [],
  "distinctApprovers": true,
  "sla": {
    "remindAfterHours": 24,
    "escalateAfterHours": 72,
    "escalateTo": {
      "role": "founder"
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
