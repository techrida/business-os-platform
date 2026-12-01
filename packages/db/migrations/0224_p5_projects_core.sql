-- 0224_p5_projects_core: the P5 projects and delivery tables (US-204 to US-219; decisions D-P5-01 to D-P5-15), the P5
-- role grants for tenants that already hold role_permissions rows, and v1 of the project_budget, change_request and
-- uat_waiver approval workflows. The project management work tables (Plane's model) are 0225.
-- Money is numeric(18,2), FX and cost rates numeric(18,6), hours numeric(5,2) (ground rules).
--
-- Every table is entity-owned (ADR 0027): tenant_id + organization_id NOT NULL with (tenant_id, organization_id) ->
-- organizations (<table>_tenant_org_fk); a FK into another entity-owned table is (tenant_id, organization_id, x); a
-- FK into a tenant-level table (parties, customers, customer_contacts, users) is (tenant_id, x). Tenant isolation is
-- these composite keys plus the API's scoped() reads, as for every other table: there is no row-level security and
-- no updated_at trigger in this schema (updated_at and version are set by the API).
--
-- The model:
--   * A project belongs to one customer (customer_party_id, the counterparty column of ADR 0027 section 5) and, when
--     it has one, to one sales order OF THAT CUSTOMER: projects_sales_order_customer_fk points through
--     (tenant_id, organization_id, sales_order_id, customer_party_id) at the new sales_orders key of the same four
--     columns, so a project can never name another customer's order (carry-forward 6). The handover is bound the
--     same way, and a project made from a handover names the handover's own order (projects_handover_fk). The link
--     is one-to-one and checked from both sides at commit: the project names the handover and its order, and the
--     accepted handover names that project back (project_handovers_project_fk).
--   * D-P5-01: a project starts as a Draft (projects_guard); origin 'handover' names its handover; origin 'manual'
--     names none and carries the audited reason.
--   * D-P5-02: Completed is reached only when the five closure checklist rows are all done or waived
--     (projects_guard), nothing leaves Completed, and a completed project's checklist never changes (the checklist
--     guard locks the project, so a change and the completion serialise), and no critical UAT observation of the
--     project is still open (D-P5-12: an approved waiver unblocks only the observations it covers; an observation
--     write that makes a blocker locks the project the same way). D-P5-10: every move into Active needs an
--     approved baseline budget (approved, or superseded by an approved revision).
--   * Budgets (D-P5-09): a baseline (revision 0) and numbered revisions, each created as a draft and never
--     renumbered. An approved or superseded version names, at commit, the approved project_budget request for it (of
--     its NPR total when the request's facts carry amountNpr), and that request never changes after. fx_rate is NPR per
--     unit (1 for NPR), and total_npr_equiv = round(total_amount * fx_rate, 2) (carry-forward 8). At commit the
--     lines sum to both totals and each line's NPR equivalent is its amount at the budget's rate, rounded either way
--     by less than a paisa (so the API can spread the rounding and still sum exactly). An approved or superseded
--     budget and its lines never change (carry-forward 7; a line write locks its budget first, so it cannot slip in
--     beside a concurrent approval); the one move allowed is approved -> superseded, naming the later revision that
--     replaces it, with every other column unchanged, and that revision is approved by the same commit.
--   * Milestones are internal until shown on purpose: customer_visible defaults to false (carry-forward 5). A
--     billing milestone names a line of its project's own sales order schedule.
--   * Cost rates are effective-dated per person (D-P5-07). A timesheet entry moves draft/returned -> submitted ->
--     line_manager_approved -> approved (returned or rejected from either stage, D-P5-11); from submission its
--     content is locked, each stage records who decided and when (two different people, neither the entry's own, and
--     the final approval keeps the line manager's record as it was), and the final approval freezes the rate card row
--     in force on the work date, its hourly rate and currency, and the computed cost. An approved entry never
--     changes (carry-forward 7). D-P5-03: an entry in half or full days stores the workday hours it was converted
--     with (project_settings.workday_hours, 8.00 by default, so a half day is 4.00).
--   * Change requests (D-P5-08): a priced one carries a signed amount (a descope is negative), its rate and its NPR
--     equivalent; requires_signed_addendum is exactly |NPR equivalent| > 100,000 (carry-forward 2), and from
--     submission on such a request names its signed addendum.
--   * UAT (D-P5-12): a waiver is the uat_waiver workflow's document, and is approved only when its approval request
--     (for that waiver) is approved. It lists the observations it covers (uat_waiver_observations, exactly
--     critical_count of them from the moment it names its request), and both the list and critical_count are frozen
--     from then on. A waived observation names an approved waiver of its session that covers it; only the
--     uat_signed_off closure item can be waived, naming the approved uat_waiver request of a waiver of its project,
--     and it is marked done or waived only when no critical observation of the project is still open. An approved
--     waiver and its approved request never change after (checked at commit, so the approval and the waiver can be
--     written in either order). A session keeps its project and an observation its session.
--
-- Column names the audit trail redacts (apps/api/src/platform/audit/cost-redaction.ts, COST_COLUMNS_BY_TABLE):
-- employee_cost_rates.hourly_rate and daily_rate; timesheet_entries.frozen_cost_rate and computed_cost;
-- project_change_requests.internal_cost_impact_npr and margin_impact_pct. Budget amounts are not among them: they
-- follow project.budget.read, which is record-scoped.
--
-- Every table is audited (audit.attach). No GRANT: 0008's default privileges give bos_app SELECT, INSERT, UPDATE,
-- DELETE on new tables. Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments. Names
-- are mirrored in src/schema/projects.ts.

-- set_config(..., true) lasts to the end of the migrator's transaction, so the grant and workflow writes below are
-- recorded as system:migration-0224. bos.tenant_id and bos.organization_id are set per tenant in those loops.
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0224', true),
	set_config('bos.correlation_id', 'migration-0224:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true),
	set_config('lock_timeout', '5s', true);
--> statement-breakpoint

-- The key a project and a handover point at, so the order they name is an order of their own customer.
ALTER TABLE "app"."sales_orders" ADD CONSTRAINT "sales_orders_tenant_org_id_customer_unique" UNIQUE("tenant_id", "organization_id", "id", "customer_party_id");
--> statement-breakpoint

-- D-P5-03: the entity's project settings. One row per entity; an entity without one uses the defaults.
CREATE TABLE "app"."project_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"workday_hours" numeric(4, 2) DEFAULT 8.00 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_settings_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_settings_tenant_org_unique" UNIQUE("tenant_id", "organization_id"),
	CONSTRAINT "project_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_settings_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_settings_workday_hours_check" CHECK ("workday_hours" > 0 AND "workday_hours" <= 24),
	CONSTRAINT "project_settings_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint

-- The project (US-206, US-207). contract_value is in currency, contract_value_npr its NPR value at fx_rate.
CREATE TABLE "app"."projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"origin" text NOT NULL,
	"type" text NOT NULL,
	"customer_party_id" uuid,
	"customer_party_kind" text GENERATED ALWAYS AS ('customer') STORED,
	"customer_contact_id" uuid,
	"sales_order_id" uuid,
	"quotation_id" uuid,
	"handover_id" uuid,
	"project_manager_user_id" uuid NOT NULL,
	"department_id" uuid,
	"scope" text DEFAULT '' NOT NULL,
	"planned_start" date,
	"planned_end" date,
	"currency" char(3) DEFAULT 'NPR' NOT NULL,
	"fx_rate" numeric(18, 6) DEFAULT 1 NOT NULL,
	"contract_value" numeric(18, 2) DEFAULT 0 NOT NULL,
	"contract_value_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"manual_reason" text,
	"baseline_budget_approved_at" timestamp with time zone,
	"hold_reason" text,
	"held_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "projects_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "projects_tenant_org_id_sales_order_unique" UNIQUE("tenant_id", "organization_id", "id", "sales_order_id"),
	CONSTRAINT "projects_tenant_org_id_sales_order_handover_unique" UNIQUE("tenant_id", "organization_id", "id", "sales_order_id", "handover_id"),
	CONSTRAINT "projects_tenant_org_code_unique" UNIQUE("tenant_id", "organization_id", "code"),
	CONSTRAINT "projects_tenant_org_handover_unique" UNIQUE("tenant_id", "organization_id", "handover_id"),
	CONSTRAINT "projects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "projects_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "projects_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "projects_customer_fk" FOREIGN KEY ("tenant_id", "customer_party_id") REFERENCES "app"."customers"("tenant_id", "id"),
	CONSTRAINT "projects_customer_contact_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_contact_id") REFERENCES "app"."customer_contacts"("tenant_id", "customer_id", "id"),
	CONSTRAINT "projects_sales_order_customer_fk" FOREIGN KEY ("tenant_id", "organization_id", "sales_order_id", "customer_party_id") REFERENCES "app"."sales_orders"("tenant_id", "organization_id", "id", "customer_party_id"),
	CONSTRAINT "projects_quotation_fk" FOREIGN KEY ("tenant_id", "organization_id", "quotation_id") REFERENCES "app"."quotations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "projects_project_manager_user_fk" FOREIGN KEY ("tenant_id", "project_manager_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "projects_department_fk" FOREIGN KEY ("tenant_id", "organization_id", "department_id") REFERENCES "app"."departments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "projects_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "projects_status_check" CHECK ("status" in ('draft', 'planned', 'active', 'on_hold', 'completed')),
	CONSTRAINT "projects_origin_check" CHECK ("origin" in ('handover', 'manual')),
	CONSTRAINT "projects_type_check" CHECK ("type" in ('service', 'hardware', 'software', 'mixed')),
	CONSTRAINT "projects_customer_check" CHECK ("customer_party_id" IS NOT NULL),
	CONSTRAINT "projects_code_check" CHECK (length(btrim("code")) > 0),
	CONSTRAINT "projects_name_check" CHECK (length(btrim("name")) > 0),
	CONSTRAINT "projects_origin_handover_check" CHECK (("origin" = 'handover') = ("handover_id" IS NOT NULL) AND ("handover_id" IS NULL OR "sales_order_id" IS NOT NULL)),
	CONSTRAINT "projects_manual_reason_check" CHECK (("origin" = 'manual') = (COALESCE(length(btrim("manual_reason")), 0) > 0)),
	CONSTRAINT "projects_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "projects_amounts_check" CHECK ("fx_rate" > 0 AND "contract_value" >= 0 AND "contract_value_npr" >= 0),
	CONSTRAINT "projects_npr_check" CHECK (CASE WHEN "currency" = 'NPR' THEN "fx_rate" = 1 AND "contract_value_npr" = "contract_value" ELSE "contract_value_npr" = round("contract_value" * "fx_rate", 2) END),
	CONSTRAINT "projects_planned_dates_check" CHECK ("planned_start" IS NULL OR "planned_end" IS NULL OR "planned_start" <= "planned_end"),
	CONSTRAINT "projects_active_budget_check" CHECK ("status" NOT IN ('active', 'completed') OR "baseline_budget_approved_at" IS NOT NULL),
	CONSTRAINT "projects_hold_check" CHECK (("status" = 'on_hold') = ("held_at" IS NOT NULL) AND ("status" <> 'on_hold' OR COALESCE(length(btrim("hold_reason")), 0) > 0)),
	CONSTRAINT "projects_completed_check" CHECK (("status" = 'completed') = ("completed_at" IS NOT NULL)),
	CONSTRAINT "projects_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "projects_tenant_customer_party_idx" ON "app"."projects" USING btree ("tenant_id", "customer_party_id");
--> statement-breakpoint
CREATE INDEX "projects_tenant_org_status_idx" ON "app"."projects" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
CREATE INDEX "projects_tenant_org_pm_idx" ON "app"."projects" USING btree ("tenant_id", "organization_id", "project_manager_user_id");
--> statement-breakpoint
CREATE INDEX "projects_tenant_org_sales_order_idx" ON "app"."projects" USING btree ("tenant_id", "organization_id", "sales_order_id");
--> statement-breakpoint

-- The Sales-to-delivery handover (US-204, US-205, D-P5-15): one per sales order, bound to the order's customer.
-- checklist is the list of HandoverChecklistEntry objects. escalation_required turns on at the second return.
CREATE TABLE "app"."project_handovers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"sales_order_id" uuid NOT NULL,
	"customer_party_id" uuid,
	"customer_party_kind" text GENERATED ALWAYS AS ('customer') STORED,
	"quotation_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proposed_project_manager_user_id" uuid,
	"submitted_at" timestamp with time zone,
	"submitted_by" uuid,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"return_reason" text,
	"return_count" integer DEFAULT 0 NOT NULL,
	"escalation_required" boolean GENERATED ALWAYS AS ("return_count" >= 2) STORED,
	"escalated_at" timestamp with time zone,
	"project_id" uuid,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_handovers_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_handovers_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_handovers_tenant_org_id_sales_order_unique" UNIQUE("tenant_id", "organization_id", "id", "sales_order_id"),
	CONSTRAINT "project_handovers_tenant_org_id_sales_order_project_unique" UNIQUE("tenant_id", "organization_id", "id", "sales_order_id", "project_id"),
	CONSTRAINT "project_handovers_tenant_org_sales_order_unique" UNIQUE("tenant_id", "organization_id", "sales_order_id"),
	CONSTRAINT "project_handovers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_handovers_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_handovers_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "project_handovers_customer_fk" FOREIGN KEY ("tenant_id", "customer_party_id") REFERENCES "app"."customers"("tenant_id", "id"),
	CONSTRAINT "project_handovers_sales_order_customer_fk" FOREIGN KEY ("tenant_id", "organization_id", "sales_order_id", "customer_party_id") REFERENCES "app"."sales_orders"("tenant_id", "organization_id", "id", "customer_party_id"),
	CONSTRAINT "project_handovers_quotation_fk" FOREIGN KEY ("tenant_id", "organization_id", "quotation_id") REFERENCES "app"."quotations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_handovers_proposed_pm_user_fk" FOREIGN KEY ("tenant_id", "proposed_project_manager_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_handovers_submitted_by_user_fk" FOREIGN KEY ("tenant_id", "submitted_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_handovers_decided_by_user_fk" FOREIGN KEY ("tenant_id", "decided_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_handovers_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_handovers_status_check" CHECK ("status" in ('draft', 'submitted', 'returned', 'accepted')),
	CONSTRAINT "project_handovers_customer_check" CHECK ("customer_party_id" IS NOT NULL),
	CONSTRAINT "project_handovers_checklist_check" CHECK (jsonb_typeof("checklist") = 'array'),
	CONSTRAINT "project_handovers_submitted_check" CHECK ("status" = 'draft' OR ("submitted_at" IS NOT NULL AND "submitted_by" IS NOT NULL)),
	CONSTRAINT "project_handovers_decided_check" CHECK ("status" NOT IN ('returned', 'accepted') OR ("decided_at" IS NOT NULL AND "decided_by" IS NOT NULL)),
	CONSTRAINT "project_handovers_return_check" CHECK ("status" <> 'returned' OR COALESCE(length(btrim("return_reason")), 0) > 0),
	CONSTRAINT "project_handovers_return_count_check" CHECK ("return_count" >= 0),
	CONSTRAINT "project_handovers_escalated_check" CHECK ("escalated_at" IS NULL OR "return_count" >= 2),
	CONSTRAINT "project_handovers_project_check" CHECK (("status" = 'accepted') = ("project_id" IS NOT NULL)),
	CONSTRAINT "project_handovers_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "project_handovers_tenant_customer_party_idx" ON "app"."project_handovers" USING btree ("tenant_id", "customer_party_id");
--> statement-breakpoint
CREATE INDEX "project_handovers_tenant_org_status_idx" ON "app"."project_handovers" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
-- The two halves of the handover <-> project cycle, each pointing at the other's row with the same sales order and
-- naming itself back: a project made from a handover names the handover's own sales order (so its customer too) and
-- that handover names the project; an accepted handover names a project of its own order that names the handover.
-- Checked at commit (both rows are written in one transaction). MATCH SIMPLE: not checked while the link is NULL.
ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_handover_fk" FOREIGN KEY ("tenant_id", "organization_id", "handover_id", "sales_order_id", "id") REFERENCES "app"."project_handovers"("tenant_id", "organization_id", "id", "sales_order_id", "project_id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "app"."project_handovers" ADD CONSTRAINT "project_handovers_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "sales_order_id", "id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id", "sales_order_id", "handover_id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint

-- The project team (US-207). Only a team member can be given a work item (pm_work_item_assignees, 0225).
CREATE TABLE "app"."project_team_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"project_role" text NOT NULL,
	"joined_on" date DEFAULT CURRENT_DATE NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_team_members_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_team_members_tenant_org_project_user_unique" UNIQUE("tenant_id", "organization_id", "project_id", "user_id"),
	CONSTRAINT "project_team_members_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_team_members_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_team_members_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_team_members_user_fk" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_team_members_role_check" CHECK (length(btrim("project_role")) BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE INDEX "project_team_members_tenant_user_idx" ON "app"."project_team_members" USING btree ("tenant_id", "user_id");
--> statement-breakpoint

-- D-P5-02: the five closure checklist items of a project, one row each. Only uat_signed_off can be waived (D-P5-12
-- provides a waiver only for open critical UAT findings), and a waived item names its approved uat_waiver request.
-- The other four items are done, or open.
CREATE TABLE "app"."project_closure_checklists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"waiver_approval_request_id" uuid,
	"note" text,
	"completed_at" timestamp with time zone,
	"completed_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_closure_checklists_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_closure_checklists_tenant_org_project_item_unique" UNIQUE("tenant_id", "organization_id", "project_id", "item"),
	CONSTRAINT "project_closure_checklists_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_closure_checklists_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_closure_checklists_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_closure_checklists_waiver_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "waiver_approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_closure_checklists_completed_by_user_fk" FOREIGN KEY ("tenant_id", "completed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_closure_checklists_item_check" CHECK ("item" in ('deliverables_accepted', 'uat_signed_off', 'billing_complete', 'support_handover', 'profitability_reviewed')),
	CONSTRAINT "project_closure_checklists_state_check" CHECK ("state" in ('open', 'done', 'waived')),
	CONSTRAINT "project_closure_checklists_waiver_check" CHECK (("state" = 'waived') = ("waiver_approval_request_id" IS NOT NULL)),
	CONSTRAINT "project_closure_checklists_waivable_check" CHECK ("state" <> 'waived' OR "item" = 'uat_signed_off'),
	CONSTRAINT "project_closure_checklists_completed_check" CHECK (("state" = 'open') = ("completed_at" IS NULL)),
	CONSTRAINT "project_closure_checklists_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint

-- Budget versions (US-208, D-P5-09): revision 0 is the baseline. superseded_by_budget_id names the later revision of
-- the same project that replaced an approved version.
CREATE TABLE "app"."project_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"revision_no" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"currency" char(3) NOT NULL,
	"fx_rate" numeric(18, 6) NOT NULL,
	"total_amount" numeric(18, 2) DEFAULT 0 NOT NULL,
	"total_npr_equiv" numeric(18, 2) DEFAULT 0 NOT NULL,
	"reason" text,
	"approval_request_id" uuid,
	"submitted_at" timestamp with time zone,
	"submitted_by" uuid,
	"approved_at" timestamp with time zone,
	"rejected_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"superseded_by_budget_id" uuid,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_budgets_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_budgets_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_budgets_tenant_org_project_id_unique" UNIQUE("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "project_budgets_tenant_org_project_revision_unique" UNIQUE("tenant_id", "organization_id", "project_id", "revision_no"),
	CONSTRAINT "project_budgets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_budgets_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_budgets_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_budgets_superseded_by_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "superseded_by_budget_id") REFERENCES "app"."project_budgets"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "project_budgets_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_budgets_submitted_by_user_fk" FOREIGN KEY ("tenant_id", "submitted_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_budgets_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_budgets_kind_check" CHECK ("kind" in ('baseline', 'revision')),
	CONSTRAINT "project_budgets_status_check" CHECK ("status" in ('draft', 'pending_approval', 'approved', 'rejected', 'superseded')),
	CONSTRAINT "project_budgets_revision_check" CHECK (("kind" = 'baseline') = ("revision_no" = 0) AND "revision_no" >= 0),
	CONSTRAINT "project_budgets_reason_check" CHECK ("kind" = 'baseline' OR COALESCE(length(btrim("reason")), 0) > 0),
	CONSTRAINT "project_budgets_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "project_budgets_fx_rate_check" CHECK ("fx_rate" > 0),
	CONSTRAINT "project_budgets_amounts_check" CHECK ("total_amount" >= 0 AND "total_npr_equiv" >= 0),
	CONSTRAINT "project_budgets_npr_check" CHECK (CASE WHEN "currency" = 'NPR' THEN "fx_rate" = 1 AND "total_npr_equiv" = "total_amount" ELSE "total_npr_equiv" = round("total_amount" * "fx_rate", 2) END),
	CONSTRAINT "project_budgets_submitted_check" CHECK ("status" = 'draft' OR "submitted_at" IS NOT NULL),
	CONSTRAINT "project_budgets_approved_check" CHECK (("status" IN ('approved', 'superseded')) = ("approved_at" IS NOT NULL)),
	CONSTRAINT "project_budgets_approval_request_check" CHECK ("status" NOT IN ('approved', 'superseded') OR "approval_request_id" IS NOT NULL),
	CONSTRAINT "project_budgets_rejected_check" CHECK (("status" = 'rejected') = ("rejected_at" IS NOT NULL)),
	CONSTRAINT "project_budgets_superseded_check" CHECK (("status" = 'superseded') = ("superseded_at" IS NOT NULL) AND ("status" = 'superseded') = ("superseded_by_budget_id" IS NOT NULL) AND "superseded_by_budget_id" IS DISTINCT FROM "id"),
	CONSTRAINT "project_budgets_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
-- At most one approved (in force) version per project: the API supersedes the old one, then approves the new one.
CREATE UNIQUE INDEX "project_budgets_one_approved_per_project" ON "app"."project_budgets" USING btree ("tenant_id", "organization_id", "project_id") WHERE "status" = 'approved';
--> statement-breakpoint

CREATE TABLE "app"."project_budget_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"budget_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"npr_equiv" numeric(18, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_budget_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_budget_lines_tenant_org_budget_line_no_unique" UNIQUE("tenant_id", "organization_id", "budget_id", "line_no"),
	CONSTRAINT "project_budget_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_budget_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_budget_lines_budget_fk" FOREIGN KEY ("tenant_id", "organization_id", "budget_id") REFERENCES "app"."project_budgets"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_budget_lines_line_no_check" CHECK ("line_no" >= 1),
	CONSTRAINT "project_budget_lines_category_check" CHECK ("category" in ('labour', 'materials', 'subcontract', 'travel', 'contingency', 'other')),
	CONSTRAINT "project_budget_lines_description_check" CHECK (length(btrim("description")) BETWEEN 1 AND 500),
	CONSTRAINT "project_budget_lines_amounts_check" CHECK ("amount" >= 0 AND "npr_equiv" >= 0)
);
--> statement-breakpoint

-- Milestones (US-207, US-218, D-P5-06). A billing milestone names a line of its project's own sales order schedule
-- (project_milestones_project_sales_order_fk binds the order to the project's). Internal by default (carry-forward 5).
CREATE TABLE "app"."project_milestones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"due_date" date,
	"status" text DEFAULT 'planned' NOT NULL,
	"customer_visible" boolean DEFAULT false NOT NULL,
	"requires_customer_sign_off" boolean DEFAULT true NOT NULL,
	"sales_order_id" uuid,
	"sales_order_schedule_line_seq" integer,
	"billing_status" text DEFAULT 'not_billing' NOT NULL,
	"signed_off_at" timestamp with time zone,
	"signed_off_by" uuid,
	"sign_off_document_id" uuid,
	"billable_marked_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_milestones_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_milestones_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_milestones_tenant_org_project_id_unique" UNIQUE("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "project_milestones_tenant_org_project_seq_unique" UNIQUE("tenant_id", "organization_id", "project_id", "seq"),
	CONSTRAINT "project_milestones_tenant_org_schedule_line_unique" UNIQUE("tenant_id", "organization_id", "sales_order_id", "sales_order_schedule_line_seq"),
	CONSTRAINT "project_milestones_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_milestones_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_milestones_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_milestones_project_sales_order_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "sales_order_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id", "sales_order_id"),
	CONSTRAINT "project_milestones_schedule_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "sales_order_id", "sales_order_schedule_line_seq") REFERENCES "app"."billing_schedule_lines"("tenant_id", "organization_id", "sales_order_id", "seq"),
	CONSTRAINT "project_milestones_sign_off_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "sign_off_document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_milestones_signed_off_by_user_fk" FOREIGN KEY ("tenant_id", "signed_off_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_milestones_seq_check" CHECK ("seq" >= 1),
	CONSTRAINT "project_milestones_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 200),
	CONSTRAINT "project_milestones_status_check" CHECK ("status" in ('planned', 'in_progress', 'delivered', 'accepted', 'cancelled')),
	CONSTRAINT "project_milestones_billing_status_check" CHECK ("billing_status" in ('not_billing', 'pending', 'billable')),
	CONSTRAINT "project_milestones_schedule_line_check" CHECK (("sales_order_id" IS NULL) = ("sales_order_schedule_line_seq" IS NULL) AND ("sales_order_schedule_line_seq" IS NULL) = ("billing_status" = 'not_billing')),
	CONSTRAINT "project_milestones_billable_check" CHECK (("billing_status" = 'billable') = ("billable_marked_at" IS NOT NULL)),
	CONSTRAINT "project_milestones_signed_off_check" CHECK (("signed_off_at" IS NULL) = ("signed_off_by" IS NULL)),
	CONSTRAINT "project_milestones_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint

CREATE TABLE "app"."project_deliverables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"milestone_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"due_date" date,
	"status" text DEFAULT 'pending' NOT NULL,
	"document_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_deliverables_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_deliverables_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_deliverables_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_deliverables_milestone_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "milestone_id") REFERENCES "app"."project_milestones"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "project_deliverables_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 200),
	CONSTRAINT "project_deliverables_status_check" CHECK ("status" in ('pending', 'delivered', 'accepted', 'rejected')),
	CONSTRAINT "project_deliverables_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "project_deliverables_tenant_org_milestone_idx" ON "app"."project_deliverables" USING btree ("tenant_id", "organization_id", "milestone_id");
--> statement-breakpoint

-- D-P5-07: a person's cost from effective_from until effective_to (open-ended when NULL). A change is a new row; an
-- old row is only ended. One row per person and start date.
CREATE TABLE "app"."employee_cost_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"currency" char(3) DEFAULT 'NPR' NOT NULL,
	"hourly_rate" numeric(18, 6) NOT NULL,
	"daily_rate" numeric(18, 6),
	"note" text,
	"end_reason" text,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_cost_rates_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "employee_cost_rates_tenant_org_user_id_unique" UNIQUE("tenant_id", "organization_id", "user_id", "id"),
	CONSTRAINT "employee_cost_rates_tenant_org_user_from_unique" UNIQUE("tenant_id", "organization_id", "user_id", "effective_from"),
	CONSTRAINT "employee_cost_rates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "employee_cost_rates_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "employee_cost_rates_user_fk" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "employee_cost_rates_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "employee_cost_rates_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "employee_cost_rates_rates_check" CHECK ("hourly_rate" > 0 AND ("daily_rate" IS NULL OR "daily_rate" > 0)),
	CONSTRAINT "employee_cost_rates_dates_check" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
	CONSTRAINT "employee_cost_rates_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint

-- Timesheet entries (US-210, US-211, D-P5-03, D-P5-07, D-P5-11): one per person, project and piece of work. hours is
-- what the entry stands for: quantity itself, or half or all of workday_hours. Each approval stage records who
-- decided and when (the line manager's is cleared when the entry goes back to submitted). The cost fields are set
-- together, exactly on the final approval; cost_rate_id names a rate card row of the same person (the guard checks it
-- is the row in force on work_date). work_item_id's foreign key is added by 0225 with the work items table.
CREATE TABLE "app"."timesheet_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"work_item_id" uuid,
	"work_date" date NOT NULL,
	"unit" text NOT NULL,
	"quantity" numeric(5, 2) NOT NULL,
	"workday_hours" numeric(4, 2) DEFAULT 8.00 NOT NULL,
	"hours" numeric(5, 2) NOT NULL,
	"billable" boolean NOT NULL,
	"description" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"approval_request_id" uuid,
	"submitted_at" timestamp with time zone,
	"line_manager_approved_at" timestamp with time zone,
	"line_manager_approved_by" uuid,
	"approved_at" timestamp with time zone,
	"approved_by" uuid,
	"decision_reason" text,
	"cost_rate_id" uuid,
	"cost_currency" char(3),
	"frozen_cost_rate" numeric(18, 6),
	"computed_cost" numeric(18, 2),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "timesheet_entries_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "timesheet_entries_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "timesheet_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "timesheet_entries_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "timesheet_entries_user_fk" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "timesheet_entries_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "timesheet_entries_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "timesheet_entries_line_manager_user_fk" FOREIGN KEY ("tenant_id", "line_manager_approved_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "timesheet_entries_approved_by_user_fk" FOREIGN KEY ("tenant_id", "approved_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "timesheet_entries_cost_rate_fk" FOREIGN KEY ("tenant_id", "organization_id", "user_id", "cost_rate_id") REFERENCES "app"."employee_cost_rates"("tenant_id", "organization_id", "user_id", "id"),
	CONSTRAINT "timesheet_entries_unit_check" CHECK ("unit" in ('hours', 'half_day', 'full_day')),
	CONSTRAINT "timesheet_entries_status_check" CHECK ("status" in ('draft', 'submitted', 'line_manager_approved', 'approved', 'returned', 'rejected')),
	CONSTRAINT "timesheet_entries_quantity_check" CHECK ("quantity" > 0 AND ("unit" = 'hours' OR "quantity" = 1)),
	CONSTRAINT "timesheet_entries_workday_hours_check" CHECK ("workday_hours" > 0 AND "workday_hours" <= 24),
	CONSTRAINT "timesheet_entries_hours_check" CHECK ("hours" > 0 AND "hours" <= 24 AND "hours" = CASE "unit" WHEN 'hours' THEN "quantity" WHEN 'half_day' THEN round("workday_hours" / 2, 2) ELSE "workday_hours" END),
	CONSTRAINT "timesheet_entries_description_check" CHECK (length(btrim("description")) BETWEEN 1 AND 2000),
	CONSTRAINT "timesheet_entries_submitted_check" CHECK ("status" IN ('draft', 'returned') OR "submitted_at" IS NOT NULL),
	CONSTRAINT "timesheet_entries_line_manager_check" CHECK (("line_manager_approved_at" IS NULL) = ("line_manager_approved_by" IS NULL) AND ("status" NOT IN ('line_manager_approved', 'approved') OR "line_manager_approved_at" IS NOT NULL) AND ("status" NOT IN ('draft', 'submitted') OR "line_manager_approved_at" IS NULL)),
	CONSTRAINT "timesheet_entries_approved_check" CHECK (("status" = 'approved') = ("approved_at" IS NOT NULL) AND ("approved_at" IS NULL) = ("approved_by" IS NULL)),
	CONSTRAINT "timesheet_entries_approvers_check" CHECK (("line_manager_approved_by" IS NULL OR "line_manager_approved_by" <> "user_id") AND ("approved_by" IS NULL OR ("approved_by" <> "user_id" AND "approved_by" IS DISTINCT FROM "line_manager_approved_by"))),
	CONSTRAINT "timesheet_entries_reason_check" CHECK ("status" NOT IN ('returned', 'rejected') OR COALESCE(length(btrim("decision_reason")), 0) > 0),
	CONSTRAINT "timesheet_entries_cost_fields_check" CHECK (("cost_rate_id" IS NULL) = ("frozen_cost_rate" IS NULL) AND ("frozen_cost_rate" IS NULL) = ("computed_cost" IS NULL) AND ("computed_cost" IS NULL) = ("cost_currency" IS NULL)),
	CONSTRAINT "timesheet_entries_cost_frozen_check" CHECK (("status" = 'approved') = ("frozen_cost_rate" IS NOT NULL) AND ("frozen_cost_rate" IS NULL OR ("frozen_cost_rate" > 0 AND "computed_cost" = round("hours" * "frozen_cost_rate", 2) AND "cost_currency" in ('NPR', 'INR', 'USD')))),
	CONSTRAINT "timesheet_entries_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "timesheet_entries_tenant_org_user_date_idx" ON "app"."timesheet_entries" USING btree ("tenant_id", "organization_id", "user_id", "work_date");
--> statement-breakpoint
CREATE INDEX "timesheet_entries_tenant_org_project_status_idx" ON "app"."timesheet_entries" USING btree ("tenant_id", "organization_id", "project_id", "status");
--> statement-breakpoint

-- Change requests (US-212 to US-214, D-P5-08). amount is signed (negative: a descope); npr_equivalent has its sign.
-- internal_cost_impact_npr and margin_impact_pct are internal and never reach the portal.
CREATE TABLE "app"."project_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" text NOT NULL,
	"origin" text NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"requested_by" uuid NOT NULL,
	"pricing" text,
	"currency" char(3),
	"amount" numeric(18, 2),
	"fx_rate" numeric(18, 6),
	"npr_equivalent" numeric(18, 2),
	"requires_signed_addendum" boolean DEFAULT false NOT NULL,
	"signed_addendum_document_id" uuid,
	"scope_impact" text,
	"effort_hours" numeric(8, 2),
	"timeline_impact_days" integer,
	"budget_impact" text,
	"internal_cost_impact_npr" numeric(18, 2),
	"margin_impact_pct" numeric(9, 4),
	"revised_quotation_id" uuid,
	"approval_request_id" uuid,
	"customer_decision" text,
	"customer_decided_at" timestamp with time zone,
	"customer_decided_by" uuid,
	"descope_mode" text,
	"applied_at" timestamp with time zone,
	"applied_by" uuid,
	"withdrawn_reason" text,
	"document_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_change_requests_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_change_requests_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_change_requests_tenant_org_project_id_unique" UNIQUE("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "project_change_requests_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "project_change_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_change_requests_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_change_requests_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_change_requests_requested_by_user_fk" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_change_requests_addendum_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "signed_addendum_document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_change_requests_revised_quotation_fk" FOREIGN KEY ("tenant_id", "organization_id", "revised_quotation_id") REFERENCES "app"."quotations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_change_requests_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_change_requests_customer_decided_by_user_fk" FOREIGN KEY ("tenant_id", "customer_decided_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_change_requests_applied_by_user_fk" FOREIGN KEY ("tenant_id", "applied_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_change_requests_status_check" CHECK ("status" in ('submitted', 'assessing', 'pending_internal_approval', 'pending_customer_approval', 'approved', 'applied', 'rejected', 'withdrawn')),
	CONSTRAINT "project_change_requests_origin_check" CHECK ("origin" in ('portal', 'staff')),
	CONSTRAINT "project_change_requests_pricing_check" CHECK ("pricing" IS NULL OR "pricing" in ('priced', 'non_priced')),
	CONSTRAINT "project_change_requests_text_check" CHECK (length(btrim("title")) BETWEEN 1 AND 200 AND length(btrim("description")) > 0 AND length(btrim("reason")) > 0),
	CONSTRAINT "project_change_requests_priced_fields_check" CHECK (COALESCE("pricing" = 'priced', false) = ("currency" IS NOT NULL) AND ("currency" IS NULL) = ("amount" IS NULL) AND ("amount" IS NULL) = ("fx_rate" IS NULL) AND ("fx_rate" IS NULL) = ("npr_equivalent" IS NULL)),
	CONSTRAINT "project_change_requests_currency_check" CHECK ("currency" IS NULL OR "currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "project_change_requests_amount_check" CHECK ("amount" IS NULL OR ("amount" <> 0 AND sign("amount") = sign("npr_equivalent"))),
	CONSTRAINT "project_change_requests_fx_rate_check" CHECK ("fx_rate" IS NULL OR "fx_rate" > 0),
	CONSTRAINT "project_change_requests_npr_check" CHECK ("currency" IS NULL OR CASE WHEN "currency" = 'NPR' THEN "fx_rate" = 1 AND "npr_equivalent" = "amount" ELSE "npr_equivalent" = round("amount" * "fx_rate", 2) END),
	CONSTRAINT "project_change_requests_addendum_check" CHECK ("requires_signed_addendum" = COALESCE(abs("npr_equivalent") > 100000, false)),
	CONSTRAINT "project_change_requests_addendum_document_check" CHECK (NOT "requires_signed_addendum" OR "status" IN ('submitted', 'assessing', 'rejected', 'withdrawn') OR "signed_addendum_document_id" IS NOT NULL),
	CONSTRAINT "project_change_requests_assessed_check" CHECK ("status" IN ('submitted', 'assessing', 'rejected', 'withdrawn') OR "pricing" IS NOT NULL),
	CONSTRAINT "project_change_requests_effort_check" CHECK ("effort_hours" IS NULL OR "effort_hours" >= 0),
	CONSTRAINT "project_change_requests_timeline_check" CHECK ("timeline_impact_days" IS NULL OR "timeline_impact_days" BETWEEN -3650 AND 3650),
	CONSTRAINT "project_change_requests_customer_decision_check" CHECK ("customer_decision" IS NULL OR "customer_decision" in ('pending', 'approved', 'rejected')),
	CONSTRAINT "project_change_requests_descope_mode_check" CHECK ("descope_mode" IS NULL OR ("descope_mode" in ('reduce_planned_lines', 'credit_note') AND COALESCE("amount" < 0, false))),
	CONSTRAINT "project_change_requests_applied_check" CHECK (("status" = 'applied') = ("applied_at" IS NOT NULL)),
	CONSTRAINT "project_change_requests_withdrawn_check" CHECK ("status" <> 'withdrawn' OR COALESCE(length(btrim("withdrawn_reason")), 0) > 0),
	CONSTRAINT "project_change_requests_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "project_change_requests_tenant_org_project_status_idx" ON "app"."project_change_requests" USING btree ("tenant_id", "organization_id", "project_id", "status");
--> statement-breakpoint

-- User acceptance testing (US-215, D-P5-12): the package sent to the customer, its test cases, the customer's
-- observations, and the waivers of open critical ones.
CREATE TABLE "app"."uat_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"milestone_id" uuid,
	"title" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_by" uuid,
	"signed_off_at" timestamp with time zone,
	"signed_off_by" uuid,
	"sign_off_comment" text,
	"signed_document_id" uuid,
	"document_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uat_sessions_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "uat_sessions_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "uat_sessions_tenant_org_project_id_unique" UNIQUE("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "uat_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "uat_sessions_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "uat_sessions_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "uat_sessions_milestone_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "milestone_id") REFERENCES "app"."project_milestones"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "uat_sessions_sent_by_user_fk" FOREIGN KEY ("tenant_id", "sent_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "uat_sessions_signed_off_by_user_fk" FOREIGN KEY ("tenant_id", "signed_off_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "uat_sessions_signed_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "signed_document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "uat_sessions_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 200),
	CONSTRAINT "uat_sessions_status_check" CHECK ("status" in ('draft', 'sent_to_customer', 'accepted', 'accepted_with_observations', 'rejected')),
	CONSTRAINT "uat_sessions_sent_check" CHECK (("status" = 'draft') = ("sent_at" IS NULL)),
	CONSTRAINT "uat_sessions_signed_off_check" CHECK (("status" IN ('accepted', 'accepted_with_observations', 'rejected')) = ("signed_off_at" IS NOT NULL) AND ("signed_off_at" IS NULL) = ("signed_off_by" IS NULL)),
	CONSTRAINT "uat_sessions_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint

CREATE TABLE "app"."uat_test_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"uat_session_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"title" text NOT NULL,
	"steps" text,
	"expected_result" text,
	"result" text DEFAULT 'not_run' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uat_test_cases_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "uat_test_cases_tenant_org_session_id_unique" UNIQUE("tenant_id", "organization_id", "uat_session_id", "id"),
	CONSTRAINT "uat_test_cases_tenant_org_session_seq_unique" UNIQUE("tenant_id", "organization_id", "uat_session_id", "seq"),
	CONSTRAINT "uat_test_cases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "uat_test_cases_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "uat_test_cases_session_fk" FOREIGN KEY ("tenant_id", "organization_id", "uat_session_id") REFERENCES "app"."uat_sessions"("tenant_id", "organization_id", "id"),
	CONSTRAINT "uat_test_cases_seq_check" CHECK ("seq" >= 1),
	CONSTRAINT "uat_test_cases_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 300),
	CONSTRAINT "uat_test_cases_result_check" CHECK ("result" in ('not_run', 'passed', 'failed'))
);
--> statement-breakpoint

-- A waiver of one session's open critical observations (the uat_waiver workflow's document). amount_npr is the
-- billing it unblocks, never negative.
CREATE TABLE "app"."uat_waivers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"uat_session_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"amount_npr" numeric(18, 2) NOT NULL,
	"critical_count" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_request_id" uuid,
	"requested_by" uuid NOT NULL,
	"decided_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uat_waivers_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "uat_waivers_tenant_org_session_id_unique" UNIQUE("tenant_id", "organization_id", "uat_session_id", "id"),
	CONSTRAINT "uat_waivers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "uat_waivers_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "uat_waivers_session_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "uat_session_id") REFERENCES "app"."uat_sessions"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "uat_waivers_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "uat_waivers_requested_by_user_fk" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "uat_waivers_reason_check" CHECK (length(btrim("reason")) BETWEEN 1 AND 2000),
	CONSTRAINT "uat_waivers_amount_check" CHECK ("amount_npr" >= 0),
	CONSTRAINT "uat_waivers_critical_count_check" CHECK ("critical_count" >= 1),
	CONSTRAINT "uat_waivers_status_check" CHECK ("status" in ('pending', 'approved', 'rejected', 'withdrawn')),
	CONSTRAINT "uat_waivers_decided_check" CHECK (("status" IN ('approved', 'rejected')) = ("decided_at" IS NOT NULL)),
	CONSTRAINT "uat_waivers_approved_check" CHECK ("status" <> 'approved' OR "approval_request_id" IS NOT NULL),
	CONSTRAINT "uat_waivers_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint

CREATE TABLE "app"."uat_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"uat_session_id" uuid NOT NULL,
	"test_case_id" uuid,
	"severity" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"description" text NOT NULL,
	"waiver_id" uuid,
	"raised_by" uuid,
	"document_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uat_observations_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "uat_observations_tenant_org_session_id_unique" UNIQUE("tenant_id", "organization_id", "uat_session_id", "id"),
	CONSTRAINT "uat_observations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "uat_observations_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "uat_observations_session_fk" FOREIGN KEY ("tenant_id", "organization_id", "uat_session_id") REFERENCES "app"."uat_sessions"("tenant_id", "organization_id", "id"),
	CONSTRAINT "uat_observations_test_case_fk" FOREIGN KEY ("tenant_id", "organization_id", "uat_session_id", "test_case_id") REFERENCES "app"."uat_test_cases"("tenant_id", "organization_id", "uat_session_id", "id"),
	CONSTRAINT "uat_observations_waiver_fk" FOREIGN KEY ("tenant_id", "organization_id", "uat_session_id", "waiver_id") REFERENCES "app"."uat_waivers"("tenant_id", "organization_id", "uat_session_id", "id"),
	CONSTRAINT "uat_observations_raised_by_user_fk" FOREIGN KEY ("tenant_id", "raised_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "uat_observations_severity_check" CHECK ("severity" in ('critical', 'major', 'minor', 'cosmetic')),
	CONSTRAINT "uat_observations_status_check" CHECK ("status" in ('open', 'fixed', 'waived', 'closed')),
	CONSTRAINT "uat_observations_description_check" CHECK (length(btrim("description")) BETWEEN 1 AND 10000),
	CONSTRAINT "uat_observations_waived_check" CHECK ("status" <> 'waived' OR "waiver_id" IS NOT NULL),
	CONSTRAINT "uat_observations_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
-- The blocking read (hasBlockingObservation): open critical observations of a session.
CREATE INDEX "uat_observations_open_critical_idx" ON "app"."uat_observations" USING btree ("tenant_id", "organization_id", "uat_session_id") WHERE "severity" = 'critical' AND "status" = 'open';
--> statement-breakpoint

-- The observations a waiver covers (RequestUatWaiverBody.observationIds), all of the waiver's own session. Written
-- while the waiver is a pending draft (no approval request yet) and frozen from then on (uat_waiver_observations_guard).
CREATE TABLE "app"."uat_waiver_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"uat_session_id" uuid NOT NULL,
	"waiver_id" uuid NOT NULL,
	"observation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uat_waiver_observations_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "uat_waiver_observations_tenant_org_waiver_observation_unique" UNIQUE("tenant_id", "organization_id", "waiver_id", "observation_id"),
	CONSTRAINT "uat_waiver_observations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "uat_waiver_observations_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "uat_waiver_observations_waiver_fk" FOREIGN KEY ("tenant_id", "organization_id", "uat_session_id", "waiver_id") REFERENCES "app"."uat_waivers"("tenant_id", "organization_id", "uat_session_id", "id"),
	CONSTRAINT "uat_waiver_observations_observation_fk" FOREIGN KEY ("tenant_id", "organization_id", "uat_session_id", "observation_id") REFERENCES "app"."uat_observations"("tenant_id", "organization_id", "uat_session_id", "id")
);
--> statement-breakpoint
CREATE INDEX "uat_waiver_observations_tenant_org_observation_idx" ON "app"."uat_waiver_observations" USING btree ("tenant_id", "organization_id", "observation_id");
--> statement-breakpoint

-- The customer portal's shared thread and files (US-217 to US-219). Internal notes never live here.
CREATE TABLE "app"."project_portal_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"author_kind" text NOT NULL,
	"body" text NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_portal_comments_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_portal_comments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_portal_comments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_portal_comments_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_portal_comments_author_user_fk" FOREIGN KEY ("tenant_id", "author_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_portal_comments_author_kind_check" CHECK ("author_kind" in ('customer', 'staff')),
	CONSTRAINT "project_portal_comments_body_check" CHECK (length(btrim("body")) BETWEEN 1 AND 10000)
);
--> statement-breakpoint
CREATE INDEX "project_portal_comments_tenant_org_project_idx" ON "app"."project_portal_comments" USING btree ("tenant_id", "organization_id", "project_id", "created_at");
--> statement-breakpoint

CREATE TABLE "app"."project_shared_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"shared_by" text NOT NULL,
	"shared_by_user_id" uuid NOT NULL,
	"change_request_id" uuid,
	"uat_session_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_shared_documents_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "project_shared_documents_tenant_org_project_document_unique" UNIQUE("tenant_id", "organization_id", "project_id", "document_id"),
	CONSTRAINT "project_shared_documents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "project_shared_documents_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "project_shared_documents_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_shared_documents_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "project_shared_documents_shared_by_user_fk" FOREIGN KEY ("tenant_id", "shared_by_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "project_shared_documents_change_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "change_request_id") REFERENCES "app"."project_change_requests"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "project_shared_documents_uat_session_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "uat_session_id") REFERENCES "app"."uat_sessions"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "project_shared_documents_kind_check" CHECK ("kind" in ('purchase_order', 'acceptance_evidence', 'change_request_file', 'uat_feedback', 'deliverable', 'other')),
	CONSTRAINT "project_shared_documents_shared_by_check" CHECK ("shared_by" in ('customer', 'staff'))
);
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------------------------
-- Triggers. Not SECURITY DEFINER: they read only rows the writing role may read already. Errors are check_violation
-- with the named pseudo-constraint, as 0020 and 0021 do. A guard that looks up the parent row a rule depends on
-- refuses the write when it finds none (one statement can write a child before its parent, with a data-modifying
-- WITH, and the FK is checked only at the end of the statement), rather than skip the rule.
--
-- Lock order. Every audited write ends in the tenant audit lock (audit.capture_row, an AFTER trigger, 0008), held
-- to commit; a statement takes the row locks below first, so within one statement nothing waits on a row while
-- holding the audit lock. A parent row that writers of its children serialise on is locked FOR NO KEY UPDATE, the
-- mode an UPDATE of that row takes, so a writer that later updates the parent in the same transaction never
-- upgrades a lock another transaction shares (FOR SHARE there was a deadlock: two sharers, one waiting on the
-- other's audit lock, the other upgrading). FOR NO KEY UPDATE does not conflict with the FOR KEY SHARE of FK checks.
--
--   writer                                        | locks, in order
--   ----------------------------------------------+-----------------------------------------------------------------
--   project UPDATE (completion included)          | project row (the UPDATE), audit lock; no child row lock
--   closure checklist INSERT/UPDATE/DELETE        | its checklist row (UPDATE/DELETE), project row(s) NO KEY UPDATE
--                                                 | in id order, audit lock
--   observation write that makes a blocker        | its observation row (UPDATE), project row NO KEY UPDATE, audit lock
--   other observation write                       | its observation row (UPDATE), audit lock
--   budget line INSERT/UPDATE/DELETE              | its line row (UPDATE/DELETE), budget row(s) NO KEY UPDATE in id
--                                                 | order, audit lock; at commit the same budget rows again
--   waiver membership INSERT/DELETE               | its membership row (DELETE), waiver row NO KEY UPDATE, audit lock
--   deferred commit checks (waivers, approvals)   | the rows they read, FOR SHARE, after every statement's locks
--
-- A parent never waits on its children (the completion and the waiver submission read them without locks), and
-- single-row writers each take one child, then its parent. The triggers cannot order everything, though: Postgres
-- locks an UPDATE/DELETE target row before its BEFORE trigger runs, so a statement that writes several children of
-- one parent holds the parent after its first row and then waits for its next row, while a concurrent writer can
-- hold that next row and wait for the parent. Likewise a caller whose transaction made an audited write first holds
-- the audit lock before the parent. Those orderings deadlock; Postgres aborts one transaction and nothing invalid
-- commits (every rule here is still checked). Callers prevent them with one rule: lock the parent row (SELECT ...
-- FOR NO KEY UPDATE on the project, budget or waiver) before the transaction's first write to its children or its
-- first audited write, and retry a transaction that fails with 40P01.
-- ---------------------------------------------------------------------------------------------------------------

-- projects: a project starts as a Draft (D-P5-01); then the lifecycle moves of PROJECT_STATUS_TRANSITIONS only
-- (Completed is terminal). Every move into Active needs an approved baseline budget (D-P5-10: approved, or superseded
-- by an approved revision; neither ever changes back), and Completed needs all five closure checklist rows done or
-- waived (D-P5-02). The project row is the one point a completion and a checklist write serialise on: the UPDATE
-- holds it, and every checklist write takes it FOR NO KEY UPDATE (project_closure_checklists_guard), so the count is a
-- plain read and takes no checklist row lock (taking one could deadlock with a writer that holds its checklist row
-- and waits for the project). Under READ COMMITTED this statement reads with a fresh snapshot, after any wait for the
-- project row, so it counts every checklist write that committed before the completion got the row. Completed also
-- needs no open critical UAT observation in any session of the project (D-P5-12: a waiver covers only the
-- observations it lists, so an approved waiver of some of them does not complete the project; a waived observation
-- always names an approved waiver that covers it, uat_observations_waiver, so open is the one blocking status, as in
-- hasBlockingObservation). That read is plain too, and serialised the same way: every observation write that makes
-- a blocker locks the project FOR NO KEY UPDATE first (uat_observations_guard), and a completion locks no
-- observation row.
CREATE FUNCTION "app"."projects_guard"() RETURNS trigger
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
			(OLD."status" = 'draft' AND NEW."status" = 'planned')
			OR (OLD."status" = 'planned' AND NEW."status" IN ('active', 'on_hold'))
			OR (OLD."status" = 'active' AND NEW."status" IN ('on_hold', 'completed'))
			OR (OLD."status" = 'on_hold' AND NEW."status" = 'active')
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
CREATE TRIGGER "projects_guard" BEFORE INSERT OR UPDATE ON "app"."projects"
FOR EACH ROW EXECUTE FUNCTION "app"."projects_guard"();
--> statement-breakpoint

-- project_closure_checklists (D-P5-02): a completed project's checklist never changes, and a row keeps the item it
-- was created as (so a done item cannot be renamed into the UAT sign-off past the blocker check below). Every write
-- locks its project row FOR NO KEY UPDATE before it is applied (and is refused when the project is not found), which
-- conflicts with the UPDATE that completes the project: a change waits for a concurrent completion (and then fails),
-- and a completion waits for a concurrent change (and then counts it). Writers of one project's checklist and
-- blockers run one at a time, so one that then completes the project in the same transaction already holds the
-- project row in the UPDATE's own mode and waits for no one (see the lock-order table above). An UPDATE or DELETE
-- already holds its checklist row when this BEFORE trigger runs; that is safe because a completion never locks
-- checklist rows (projects_guard counts them with a plain read). The UAT sign-off item becomes done or waived only
-- while no critical observation of the project is open (D-P5-12; a plain read, so resolve or waive the observations
-- before marking the item in the same transaction). This is an early refusal only: a blocker raised after it is
-- caught by the completion itself (projects_guard). A caller that made an audited write earlier in the transaction
-- should lock the project row FOR NO KEY UPDATE first.
CREATE FUNCTION "app"."project_closure_checklists_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_keys uuid[] := ARRAY[]::uuid[];
	v_project uuid;
	v_status text;
	v_found integer := 0;
BEGIN
	IF TG_OP = 'UPDATE' AND NEW."item" IS DISTINCT FROM OLD."item" THEN
		RAISE EXCEPTION 'closure checklist row % keeps its item %', OLD."id", OLD."item"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_closure_checklists_item_immutable_check';
	END IF;
	IF TG_OP <> 'INSERT' THEN
		v_keys := v_keys || ARRAY[OLD."tenant_id", OLD."organization_id", OLD."project_id"];
	END IF;
	IF TG_OP <> 'DELETE' THEN
		v_keys := v_keys || ARRAY[NEW."tenant_id", NEW."organization_id", NEW."project_id"];
	END IF;
	FOR v_project, v_status IN
		SELECT p."id", p."status" FROM "app"."projects" p
		 WHERE (p."tenant_id" = v_keys[1] AND p."organization_id" = v_keys[2] AND p."id" = v_keys[3])
		    OR (p."tenant_id" = v_keys[4] AND p."organization_id" = v_keys[5] AND p."id" = v_keys[6])
		 ORDER BY p."id"
		 FOR NO KEY UPDATE
	LOOP
		v_found := v_found + 1;
		IF v_status = 'completed' THEN
			RAISE EXCEPTION 'project % is completed and its closure checklist cannot change', v_project
				USING ERRCODE = 'check_violation', CONSTRAINT = 'project_closure_checklists_completed_check';
		END IF;
	END LOOP;
	IF v_found < (CASE WHEN cardinality(v_keys) = 6 AND v_keys[1:3] IS DISTINCT FROM v_keys[4:6] THEN 2 ELSE 1 END) THEN
		RAISE EXCEPTION 'closure checklist row of project % has no project to check', v_keys[cardinality(v_keys)]
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_closure_checklists_project_missing_check';
	END IF;
	IF TG_OP <> 'DELETE' AND NEW."item" = 'uat_signed_off' AND NEW."state" IN ('done', 'waived')
	   AND (TG_OP = 'INSERT' OR (NEW."state", NEW."waiver_approval_request_id", NEW."project_id")
	        IS DISTINCT FROM (OLD."state", OLD."waiver_approval_request_id", OLD."project_id"))
	   AND EXISTS (
		SELECT 1 FROM "app"."uat_sessions" s
		  JOIN "app"."uat_observations" o
		    ON o."tenant_id" = s."tenant_id" AND o."organization_id" = s."organization_id" AND o."uat_session_id" = s."id"
		 WHERE s."tenant_id" = NEW."tenant_id" AND s."organization_id" = NEW."organization_id" AND s."project_id" = NEW."project_id"
		   AND o."severity" = 'critical' AND o."status" = 'open'
	) THEN
		RAISE EXCEPTION 'project % has an open critical UAT observation, so its UAT sign-off item cannot be %', NEW."project_id", NEW."state"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_closure_checklists_uat_blocker_check';
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."project_closure_checklists_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "project_closure_checklists_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."project_closure_checklists"
FOR EACH ROW EXECUTE FUNCTION "app"."project_closure_checklists_guard"();
--> statement-breakpoint

-- A waived closure item names an approved uat_waiver request whose document is an approved waiver of the same project
-- (D-P5-12), checked at commit with the request and waiver locked. Neither changes after (uat_waivers_guard and
-- approval_requests_uat_waiver_guard), so the item stays backed by an approved decision.
CREATE FUNCTION "app"."project_closure_checklists_waiver"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	PERFORM 1
	  FROM "app"."approval_requests" r
	  JOIN "app"."uat_waivers" w
	    ON w."tenant_id" = r."tenant_id" AND w."organization_id" = r."organization_id" AND w."id" = r."document_id"
	 WHERE r."tenant_id" = NEW."tenant_id" AND r."organization_id" = NEW."organization_id"
	   AND r."id" = NEW."waiver_approval_request_id"
	   AND r."document_type" = 'uat_waiver' AND r."status" = 'approved'
	   AND w."project_id" = NEW."project_id" AND w."status" = 'approved' AND w."approval_request_id" = r."id"
	   FOR SHARE OF r, w;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'closure item % of project % is waived without an approved waiver of that project', NEW."item", NEW."project_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_closure_checklists_waiver_approval_check';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."project_closure_checklists_waiver"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "project_closure_checklists_waiver" AFTER INSERT OR UPDATE ON "app"."project_closure_checklists"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW."state" = 'waived')
EXECUTE FUNCTION "app"."project_closure_checklists_waiver"();
--> statement-breakpoint

-- project_budgets (carry-forward 7): a version is created as a draft and keeps its kind and revision number for good
-- (so "a later revision" read here stays true at commit); an approved or superseded version is never deleted; a
-- superseded one never changes; only an approved one is superseded, and it changes only to superseded, naming a later
-- revision of the same project, with every other column unchanged (the whole row is compared, minus the supersede
-- columns, version and updated_at).
CREATE FUNCTION "app"."project_budgets_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_ignored CONSTANT text[] := ARRAY['status', 'superseded_at', 'superseded_by_budget_id', 'version', 'updated_at'];
	v_later integer;
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."status" <> 'draft' THEN
			RAISE EXCEPTION 'a project budget is created as a draft, not %', NEW."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_immutable_check';
		END IF;
		RETURN NEW;
	END IF;
	IF TG_OP = 'DELETE' THEN
		IF OLD."status" IN ('approved', 'superseded') THEN
			RAISE EXCEPTION 'project budget % is % and cannot be deleted', OLD."id", OLD."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_immutable_check';
		END IF;
		RETURN OLD;
	END IF;
	IF NEW."revision_no" IS DISTINCT FROM OLD."revision_no" OR NEW."kind" IS DISTINCT FROM OLD."kind" THEN
		RAISE EXCEPTION 'project budget % keeps its kind and revision number (% %)', OLD."id", OLD."kind", OLD."revision_no"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_revision_immutable_check';
	END IF;
	IF OLD."status" = 'superseded' THEN
		RAISE EXCEPTION 'project budget % is superseded and immutable', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_immutable_check';
	END IF;
	IF OLD."status" = 'approved' THEN
		IF NEW."status" <> 'superseded' OR (to_jsonb(NEW) - v_ignored) IS DISTINCT FROM (to_jsonb(OLD) - v_ignored) THEN
			RAISE EXCEPTION 'project budget % is approved and immutable; only its supersession by a later revision is allowed', OLD."id"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_immutable_check';
		END IF;
		SELECT b."revision_no" INTO v_later FROM "app"."project_budgets" b
		 WHERE b."tenant_id" = NEW."tenant_id" AND b."organization_id" = NEW."organization_id"
		   AND b."project_id" = NEW."project_id" AND b."id" = NEW."superseded_by_budget_id";
		IF v_later IS NULL OR v_later <= OLD."revision_no" THEN
			RAISE EXCEPTION 'project budget % can only be superseded by a later revision of its project', OLD."id"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_supersede_check';
		END IF;
	ELSIF NEW."status" = 'superseded' THEN
		RAISE EXCEPTION 'project budget % is %; only an approved version is superseded', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_supersede_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."project_budgets_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "project_budgets_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."project_budgets"
FOR EACH ROW EXECUTE FUNCTION "app"."project_budgets_guard"();
--> statement-breakpoint

-- At commit, the revision that superseded a version is approved: the supersession and the replacement's approval are
-- one transaction (the API supersedes the old version, then approves the new one, under
-- project_budgets_one_approved_per_project), so a project is never left with a superseded version and only a draft,
-- pending or rejected replacement. The replacement is locked with the read, and its revision number is compared
-- again under that lock (it never changes, project_budgets_guard); approved, it only ever changes to superseded by a
-- later approved revision.
CREATE FUNCTION "app"."project_budgets_replacement"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_status text;
	v_revision integer;
BEGIN
	SELECT b."status", b."revision_no" INTO v_status, v_revision FROM "app"."project_budgets" b
	 WHERE b."tenant_id" = NEW."tenant_id" AND b."organization_id" = NEW."organization_id"
	   AND b."project_id" = NEW."project_id" AND b."id" = NEW."superseded_by_budget_id"
	 FOR SHARE;
	IF v_status IS DISTINCT FROM 'approved' THEN
		RAISE EXCEPTION 'project budget % is superseded by %, which is % and not approved', NEW."id", NEW."superseded_by_budget_id", COALESCE(v_status, 'missing')
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_replacement_check';
	END IF;
	IF v_revision <= NEW."revision_no" THEN
		RAISE EXCEPTION 'project budget % (revision %) is superseded by revision %, which is not later', NEW."id", NEW."revision_no", v_revision
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_supersede_check';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."project_budgets_replacement"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "project_budgets_replacement" AFTER UPDATE OF "status" ON "app"."project_budgets"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW."status" = 'superseded' AND OLD."status" <> 'superseded')
EXECUTE FUNCTION "app"."project_budgets_replacement"();
--> statement-breakpoint

-- D-P5-09, D-P5-10, US-208: at commit, an approved or superseded version names its approval evidence, the approved
-- project_budget request of the same tenant and entity for this very version (locked with the read). When the
-- request's routing facts carry amountNpr, it is this version's NPR total. The binding never changes after: an
-- approved version is immutable but for its supersession (project_budgets_guard), and an approved project_budget
-- request never leaves approved, changes its document or its facts (approval_requests_p5_decision_guard). So the
-- baseline that activation trusts (projects_guard) always rests on a Management-approved request.
CREATE FUNCTION "app"."project_budgets_approval"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_type text;
	v_document uuid;
	v_status text;
	v_has_amount boolean;
	v_amount text;
	v_amount_ok boolean;
BEGIN
	SELECT r."document_type", r."document_id", r."status", r."facts" ? 'amountNpr', r."facts" ->> 'amountNpr'
	  INTO v_type, v_document, v_status, v_has_amount, v_amount
	  FROM "app"."approval_requests" r
	 WHERE r."tenant_id" = NEW."tenant_id" AND r."organization_id" = NEW."organization_id" AND r."id" = NEW."approval_request_id"
	 FOR SHARE;
	IF v_type IS DISTINCT FROM 'project_budget' OR v_document IS DISTINCT FROM NEW."id" OR v_status IS DISTINCT FROM 'approved' THEN
		RAISE EXCEPTION 'project budget % (%) names approval request %, which is not an approved project_budget request for it', NEW."id", NEW."status", NEW."approval_request_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_approval_check';
	END IF;
	-- A malformed amount is a mismatch, not a cast error.
	v_amount_ok := false;
	IF v_amount ~ '^-?[0-9]+(\.[0-9]+)?$' THEN
		v_amount_ok := v_amount::numeric = NEW."total_npr_equiv";
	END IF;
	IF v_has_amount AND NOT v_amount_ok THEN
		RAISE EXCEPTION 'project budget % totals NPR %, but its approval request % was for NPR %', NEW."id", NEW."total_npr_equiv", NEW."approval_request_id", COALESCE(v_amount, 'null')
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budgets_approval_amount_check';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."project_budgets_approval"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "project_budgets_approval" AFTER UPDATE ON "app"."project_budgets"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW."status" IN ('approved', 'superseded'))
EXECUTE FUNCTION "app"."project_budgets_approval"();
--> statement-breakpoint

-- project_budget_lines: the lines of an approved or superseded budget are never added, changed or removed. Every
-- budget the write touches (both, when a line moves) is locked first, in id order and FOR NO KEY UPDATE (the mode the
-- totals check takes at commit, so two writers of one budget queue here rather than deadlock there), and its status
-- is read under the lock: a concurrent approval either commits first, and this write sees it, or waits for this
-- transaction to commit. A write whose budget is not found is refused.
CREATE FUNCTION "app"."project_budget_lines_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_keys uuid[] := ARRAY[]::uuid[];
	v_budget uuid;
	v_status text;
	v_found integer := 0;
BEGIN
	IF TG_OP <> 'INSERT' THEN
		v_keys := v_keys || ARRAY[OLD."tenant_id", OLD."organization_id", OLD."budget_id"];
	END IF;
	IF TG_OP <> 'DELETE' THEN
		v_keys := v_keys || ARRAY[NEW."tenant_id", NEW."organization_id", NEW."budget_id"];
	END IF;
	FOR v_budget, v_status IN
		SELECT b."id", b."status" FROM "app"."project_budgets" b
		 WHERE (b."tenant_id" = v_keys[1] AND b."organization_id" = v_keys[2] AND b."id" = v_keys[3])
		    OR (b."tenant_id" = v_keys[4] AND b."organization_id" = v_keys[5] AND b."id" = v_keys[6])
		 ORDER BY b."id"
		 FOR NO KEY UPDATE
	LOOP
		v_found := v_found + 1;
		IF v_status IN ('approved', 'superseded') THEN
			RAISE EXCEPTION 'project budget % is % and its lines are immutable', v_budget, v_status
				USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budget_lines_immutable_check';
		END IF;
	END LOOP;
	IF v_found < (CASE WHEN cardinality(v_keys) = 6 AND v_keys[1:3] IS DISTINCT FROM v_keys[4:6] THEN 2 ELSE 1 END) THEN
		RAISE EXCEPTION 'project budget line of budget % has no budget to check', v_keys[cardinality(v_keys)]
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budget_lines_budget_missing_check';
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."project_budget_lines_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "project_budget_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."project_budget_lines"
FOR EACH ROW EXECUTE FUNCTION "app"."project_budget_lines_guard"();
--> statement-breakpoint

-- The budget sum (carry-forward 8), checked at commit for every budget a statement touched: the lines sum to
-- total_amount and to total_npr_equiv, and each line's NPR equivalent is its amount at the budget's rate, off by
-- less than one paisa. The budget row is locked first (as 0020's schedule sum), so two writers serialise.
CREATE FUNCTION "app"."project_budget_check_totals"(p_tenant uuid, p_org uuid, p_budget uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_total numeric;
	v_total_npr numeric;
	v_rate numeric;
	v_sum numeric;
	v_sum_npr numeric;
	v_off bigint;
BEGIN
	SELECT b."total_amount", b."total_npr_equiv", b."fx_rate" INTO v_total, v_total_npr, v_rate
	  FROM "app"."project_budgets" b
	 WHERE b."tenant_id" = p_tenant AND b."organization_id" = p_org AND b."id" = p_budget
	 FOR NO KEY UPDATE;
	IF NOT FOUND THEN
		RETURN;
	END IF;
	SELECT COALESCE(sum(l."amount"), 0), COALESCE(sum(l."npr_equiv"), 0),
	       count(*) FILTER (WHERE abs(l."npr_equiv" - l."amount" * v_rate) >= 0.01)
	  INTO v_sum, v_sum_npr, v_off
	  FROM "app"."project_budget_lines" l
	 WHERE l."tenant_id" = p_tenant AND l."organization_id" = p_org AND l."budget_id" = p_budget;
	IF v_sum <> v_total OR v_sum_npr <> v_total_npr THEN
		RAISE EXCEPTION 'project budget %: lines sum to % (NPR %), not the totals % (NPR %)', p_budget, v_sum, v_sum_npr, v_total, v_total_npr
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budget_lines_sum_check';
	END IF;
	IF v_off > 0 THEN
		RAISE EXCEPTION 'project budget %: % lines have an NPR equivalent that is not their amount at rate %', p_budget, v_off, v_rate
			USING ERRCODE = 'check_violation', CONSTRAINT = 'project_budget_lines_npr_check';
	END IF;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."project_budget_check_totals"(uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "app"."project_budget_check_totals"(uuid, uuid, uuid) TO "bos_app";
--> statement-breakpoint
CREATE FUNCTION "app"."project_budget_lines_totals"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP IN ('UPDATE', 'DELETE') THEN
		PERFORM "app"."project_budget_check_totals"(OLD."tenant_id", OLD."organization_id", OLD."budget_id");
	END IF;
	IF TG_OP IN ('INSERT', 'UPDATE') THEN
		PERFORM "app"."project_budget_check_totals"(NEW."tenant_id", NEW."organization_id", NEW."budget_id");
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."project_budget_lines_totals"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "project_budget_lines_totals" AFTER INSERT OR UPDATE OR DELETE ON "app"."project_budget_lines"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "app"."project_budget_lines_totals"();
--> statement-breakpoint
CREATE FUNCTION "app"."project_budgets_totals"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	PERFORM "app"."project_budget_check_totals"(NEW."tenant_id", NEW."organization_id", NEW."id");
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."project_budgets_totals"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "project_budgets_totals" AFTER INSERT OR UPDATE OF "total_amount", "total_npr_equiv", "fx_rate", "currency" ON "app"."project_budgets"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "app"."project_budgets_totals"();
--> statement-breakpoint

-- timesheet_entries (US-210, D-P5-07, D-P5-11, carry-forward 7). An entry is created as a draft (or submitted
-- straight away) and moves only draft/returned -> submitted -> line_manager_approved -> approved, or back to returned,
-- or to rejected, from either approval stage. Once submitted its content is locked: only a move changes it, and each
-- decision column changes only with the move that owns it (the final approval leaves the line manager's actor and
-- time as they were). Nobody approves their own entry and the two approvers differ (timesheet_entries_approvers_check;
-- the API escalates a collision to operations_head, D-P5-11). The final approval freezes the employee's rate card
-- row in force on work_date (the latest effective_from on or before it, not ended before it), with its hourly rate
-- and currency; the CHECKs tie the computed cost to it. An approved entry never changes and is never deleted, nor is
-- a rejected or in-flight one.
CREATE FUNCTION "app"."timesheet_entries_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_decision CONSTANT text[] := ARRAY['status', 'approval_request_id', 'submitted_at', 'line_manager_approved_at',
		'line_manager_approved_by', 'approved_at', 'approved_by', 'decision_reason', 'cost_rate_id', 'cost_currency',
		'frozen_cost_rate', 'computed_cost', 'version', 'updated_at'];
	v_bookkeeping CONSTANT text[] := ARRAY['approval_request_id', 'version', 'updated_at'];
	v_rate_id uuid;
	v_rate numeric;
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
		SELECT r."id", r."hourly_rate", r."currency" INTO v_rate_id, v_rate, v_currency
		  FROM "app"."employee_cost_rates" r
		 WHERE r."tenant_id" = NEW."tenant_id" AND r."organization_id" = NEW."organization_id"
		   AND r."user_id" = NEW."user_id" AND r."effective_from" <= NEW."work_date"
		   AND (r."effective_to" IS NULL OR r."effective_to" >= NEW."work_date")
		 ORDER BY r."effective_from" DESC
		 LIMIT 1
		 FOR SHARE;
		IF v_rate_id IS NULL OR NEW."cost_rate_id" IS DISTINCT FROM v_rate_id
		   OR NEW."frozen_cost_rate" IS DISTINCT FROM v_rate OR NEW."cost_currency" IS DISTINCT FROM v_currency THEN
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
CREATE TRIGGER "timesheet_entries_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."timesheet_entries"
FOR EACH ROW EXECUTE FUNCTION "app"."timesheet_entries_guard"();
--> statement-breakpoint

-- uat_sessions: a session keeps its project, so its observations cannot be carried into (or out of) a project past
-- the completion check (projects_guard).
CREATE FUNCTION "app"."uat_sessions_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF NEW."project_id" IS DISTINCT FROM OLD."project_id" THEN
		RAISE EXCEPTION 'uat session % keeps its project %', OLD."id", OLD."project_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_sessions_project_immutable_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."uat_sessions_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "uat_sessions_guard" BEFORE UPDATE ON "app"."uat_sessions"
FOR EACH ROW EXECUTE FUNCTION "app"."uat_sessions_guard"();
--> statement-breakpoint

-- uat_observations (D-P5-12, D-P5-02): an observation keeps its session. A write that makes a blocker (an open
-- critical observation: inserted so, or reopened, or raised to critical) locks its project FOR NO KEY UPDATE first
-- and is refused on a completed project, or when its session (and so its project) is not found. That lock conflicts
-- with the UPDATE that completes the project, and with checklist writes and other blockers of the project, so they
-- run one at a time: the blocker waits for a concurrent completion (and then fails), and a completion waits for the
-- blocker (and then sees it, projects_guard); a transaction that holds it and then updates the project upgrades
-- nothing. Lock order: the observation row (an UPDATE holds it already), then the project, then (AFTER triggers) the
-- tenant audit lock; a completion takes the project row, then the audit lock, and locks no observation row (see the
-- lock-order table above). A caller that made an audited write earlier in the same transaction (a sign-off that
-- updates the session, then raises observations) already holds the audit lock and would take the project after it,
-- the reverse of a completion: it should lock the project row FOR NO KEY UPDATE before its first audited write. A
-- write that resolves or keeps a blocker takes no lock (it cannot let a completion through that would otherwise
-- fail).
CREATE FUNCTION "app"."uat_observations_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_project uuid;
	v_status text;
BEGIN
	IF TG_OP = 'UPDATE' AND NEW."uat_session_id" IS DISTINCT FROM OLD."uat_session_id" THEN
		RAISE EXCEPTION 'uat observation % keeps its session %', OLD."id", OLD."uat_session_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_observations_session_immutable_check';
	END IF;
	IF NEW."severity" = 'critical' AND NEW."status" = 'open'
	   AND (TG_OP = 'INSERT' OR OLD."severity" <> 'critical' OR OLD."status" <> 'open') THEN
		SELECT p."id", p."status" INTO v_project, v_status
		  FROM "app"."uat_sessions" s
		  JOIN "app"."projects" p
		    ON p."tenant_id" = s."tenant_id" AND p."organization_id" = s."organization_id" AND p."id" = s."project_id"
		 WHERE s."tenant_id" = NEW."tenant_id" AND s."organization_id" = NEW."organization_id" AND s."id" = NEW."uat_session_id"
		   FOR NO KEY UPDATE OF p;
		IF NOT FOUND THEN
			RAISE EXCEPTION 'uat observation % names session %, which has no project to check', NEW."id", NEW."uat_session_id"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_observations_session_missing_check';
		END IF;
		IF v_status = 'completed' THEN
			RAISE EXCEPTION 'project % is completed and takes no open critical UAT observation', v_project
				USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_observations_completed_check';
		END IF;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."uat_observations_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "uat_observations_guard" BEFORE INSERT OR UPDATE ON "app"."uat_observations"
FOR EACH ROW EXECUTE FUNCTION "app"."uat_observations_guard"();
--> statement-breakpoint

-- uat_waivers (D-P5-12): once a waiver names its approval request it keeps that request and its critical_count (so
-- the observations it covers, frozen from then on, stay the ones and the number the request was for); an approved
-- waiver never changes or goes away, so what it waived stays waived.
CREATE FUNCTION "app"."uat_waivers_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'UPDATE' AND OLD."approval_request_id" IS NOT NULL
	   AND (NEW."approval_request_id", NEW."critical_count") IS DISTINCT FROM (OLD."approval_request_id", OLD."critical_count") THEN
		RAISE EXCEPTION 'uat waiver % keeps its approval request % and critical count %', OLD."id", OLD."approval_request_id", OLD."critical_count"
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
--> statement-breakpoint
CREATE TRIGGER "uat_waivers_guard" BEFORE UPDATE OR DELETE ON "app"."uat_waivers"
FOR EACH ROW EXECUTE FUNCTION "app"."uat_waivers_guard"();
--> statement-breakpoint

-- At commit: a waiver's approval request is the uat_waiver workflow's request for this waiver, and an approved waiver's
-- request is approved (the request is locked with the read); and a waiver that names its request, pending, approved or
-- not, covers exactly critical_count observations. So the list submitted for approval is the consistent one, and an
-- approval is never refused (rolled back) for a count the submission let through; the approval passes this same
-- check. The members are read without row locks: once the request is named they and critical_count are frozen
-- (uat_waiver_observations_guard, uat_waivers_guard), and a member write that raced the naming waited for the
-- waiver row and either committed first (so it is counted) or failed. Members are written first, then the request is
-- named (a waiver inserted already naming its request can take no members).
CREATE FUNCTION "app"."uat_waivers_approval"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_type text;
	v_document uuid;
	v_status text;
	v_members integer;
BEGIN
	SELECT r."document_type", r."document_id", r."status" INTO v_type, v_document, v_status
	  FROM "app"."approval_requests" r
	 WHERE r."tenant_id" = NEW."tenant_id" AND r."organization_id" = NEW."organization_id" AND r."id" = NEW."approval_request_id"
	 FOR SHARE;
	IF v_type IS DISTINCT FROM 'uat_waiver' OR v_document IS DISTINCT FROM NEW."id"
	   OR (NEW."status" = 'approved' AND v_status IS DISTINCT FROM 'approved') THEN
		RAISE EXCEPTION 'uat waiver % (%) names approval request %, which is not an approved uat_waiver request for it', NEW."id", NEW."status", NEW."approval_request_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_waivers_approval_check';
	END IF;
	SELECT count(*) INTO v_members FROM "app"."uat_waiver_observations" m
	 WHERE m."tenant_id" = NEW."tenant_id" AND m."organization_id" = NEW."organization_id" AND m."waiver_id" = NEW."id";
	IF v_members <> NEW."critical_count" THEN
		RAISE EXCEPTION 'uat waiver % (%) covers % observations, not its critical count %', NEW."id", NEW."status", v_members, NEW."critical_count"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_waivers_observations_check';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."uat_waivers_approval"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "uat_waivers_approval" AFTER INSERT OR UPDATE ON "app"."uat_waivers"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW."approval_request_id" IS NOT NULL)
EXECUTE FUNCTION "app"."uat_waivers_approval"();
--> statement-breakpoint

-- At commit: a waived observation's waiver (of its own session, by uat_observations_waiver_fk) is approved and covers
-- this observation (uat_waiver_observations). The waiver is locked with the read and, approved, never changes after;
-- its members are frozen once it names its request.
CREATE FUNCTION "app"."uat_observations_waiver"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_status text;
BEGIN
	SELECT w."status" INTO v_status FROM "app"."uat_waivers" w
	 WHERE w."tenant_id" = NEW."tenant_id" AND w."organization_id" = NEW."organization_id"
	   AND w."uat_session_id" = NEW."uat_session_id" AND w."id" = NEW."waiver_id"
	 FOR SHARE;
	IF v_status IS DISTINCT FROM 'approved' THEN
		RAISE EXCEPTION 'uat observation % is waived by waiver %, which is % and not approved', NEW."id", NEW."waiver_id", COALESCE(v_status, 'missing')
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_observations_waiver_approval_check';
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM "app"."uat_waiver_observations" m
		 WHERE m."tenant_id" = NEW."tenant_id" AND m."organization_id" = NEW."organization_id"
		   AND m."waiver_id" = NEW."waiver_id" AND m."observation_id" = NEW."id"
	) THEN
		RAISE EXCEPTION 'uat observation % is waived by waiver %, which does not cover it', NEW."id", NEW."waiver_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_observations_waiver_member_check';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."uat_observations_waiver"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "uat_observations_waiver" AFTER INSERT OR UPDATE ON "app"."uat_observations"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW."status" = 'waived')
EXECUTE FUNCTION "app"."uat_observations_waiver"();
--> statement-breakpoint

-- uat_waiver_observations: a membership is added or removed only while its waiver is pending and names no approval
-- request yet, and is never updated. The waiver row is locked FOR NO KEY UPDATE with the read (the lock the UPDATE
-- that names the request takes), so membership writers of one waiver, and the submission, run one at a time: a
-- membership write waits for a submission (and then fails), and a submission waits for the write (and then counts it,
-- uat_waivers_approval). FOR SHARE would let two membership writers both hold the waiver, and the one that then
-- submitted would wait for the other, which may be waiting for the first's tenant audit lock: a deadlock. This BEFORE
-- trigger takes the waiver lock before the statement's own audit append (audit.capture_row is an AFTER trigger).
-- Lock order: the waiver row, then the tenant audit lock. A caller whose transaction made an audited write before
-- this one already holds the audit lock; it should lock the waiver row first (SELECT ... FOR NO KEY UPDATE).
CREATE FUNCTION "app"."uat_waiver_observations_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_row "app"."uat_waiver_observations";
	v_status text;
	v_request uuid;
BEGIN
	IF TG_OP = 'UPDATE' THEN
		RAISE EXCEPTION 'uat waiver observation % is never changed; remove it and add another', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_waiver_observations_frozen_check';
	END IF;
	IF TG_OP = 'DELETE' THEN
		v_row := OLD;
	ELSE
		v_row := NEW;
	END IF;
	SELECT w."status", w."approval_request_id" INTO v_status, v_request FROM "app"."uat_waivers" w
	 WHERE w."tenant_id" = v_row."tenant_id" AND w."organization_id" = v_row."organization_id" AND w."id" = v_row."waiver_id"
	 FOR NO KEY UPDATE;
	IF v_status IS DISTINCT FROM 'pending' OR v_request IS NOT NULL THEN
		RAISE EXCEPTION 'uat waiver % is % (approval request %) and the observations it covers are frozen', v_row."waiver_id", COALESCE(v_status, 'missing'), COALESCE(v_request::text, 'none')
			USING ERRCODE = 'check_violation', CONSTRAINT = 'uat_waiver_observations_frozen_check';
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."uat_waiver_observations_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "uat_waiver_observations_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."uat_waiver_observations"
FOR EACH ROW EXECUTE FUNCTION "app"."uat_waiver_observations_guard"();
--> statement-breakpoint

-- approval_requests (platform table, 0006): an approved uat_waiver or project_budget request never leaves approved,
-- changes the document it decided or its routing facts (a budget's amountNpr), so the waivers, observations, closure
-- items and budget versions that rest on it stay backed by that approval. Scoped by the WHEN clause to those two
-- document types and that status; the error names approval_requests_<document type>_immutable_check.
CREATE FUNCTION "app"."approval_requests_p5_decision_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'approval request % approved % % and cannot be deleted', OLD."id", OLD."document_type", OLD."document_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'approval_requests_' || OLD."document_type" || '_immutable_check';
	END IF;
	IF NEW."status" <> 'approved' OR NEW."document_type" <> OLD."document_type" OR NEW."document_id" <> OLD."document_id"
	   OR NEW."tenant_id" <> OLD."tenant_id" OR NEW."organization_id" <> OLD."organization_id"
	   OR NEW."facts" IS DISTINCT FROM OLD."facts" THEN
		RAISE EXCEPTION 'approval request % approved % % and cannot change', OLD."id", OLD."document_type", OLD."document_id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'approval_requests_' || OLD."document_type" || '_immutable_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."approval_requests_p5_decision_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "approval_requests_p5_decision_guard" BEFORE UPDATE OR DELETE ON "app"."approval_requests"
FOR EACH ROW WHEN (OLD."document_type" IN ('uat_waiver', 'project_budget') AND OLD."status" = 'approved')
EXECUTE FUNCTION "app"."approval_requests_p5_decision_guard"();
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------------------------
-- Audit: every write to these tables lands in the hash chain.
-- ---------------------------------------------------------------------------------------------------------------
SELECT audit.attach('app.project_settings');
--> statement-breakpoint
SELECT audit.attach('app.projects');
--> statement-breakpoint
SELECT audit.attach('app.project_handovers');
--> statement-breakpoint
SELECT audit.attach('app.project_team_members');
--> statement-breakpoint
SELECT audit.attach('app.project_closure_checklists');
--> statement-breakpoint
SELECT audit.attach('app.project_budgets');
--> statement-breakpoint
SELECT audit.attach('app.project_budget_lines');
--> statement-breakpoint
SELECT audit.attach('app.project_milestones');
--> statement-breakpoint
SELECT audit.attach('app.project_deliverables');
--> statement-breakpoint
SELECT audit.attach('app.employee_cost_rates');
--> statement-breakpoint
SELECT audit.attach('app.timesheet_entries');
--> statement-breakpoint
SELECT audit.attach('app.project_change_requests');
--> statement-breakpoint
SELECT audit.attach('app.uat_sessions');
--> statement-breakpoint
SELECT audit.attach('app.uat_test_cases');
--> statement-breakpoint
SELECT audit.attach('app.uat_waivers');
--> statement-breakpoint
SELECT audit.attach('app.uat_observations');
--> statement-breakpoint
SELECT audit.attach('app.uat_waiver_observations');
--> statement-breakpoint
SELECT audit.attach('app.project_portal_comments');
--> statement-breakpoint
SELECT audit.attach('app.project_shared_documents');
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------------------------
-- Role grants: the P5 permissions of every role, and every grant of the new customer_admin role, exactly as
-- DEFAULT_ROLE_PERMISSIONS in packages/contracts holds them (the Founder holds every permission there). Same rules as
-- 0175: only tenants that already hold role_permissions rows get them (a tenant with none still runs on the code
-- defaults, and a row written there would strip every other role); rows are `seeded`; a role that already holds the
-- permission keeps its row; the authz version moves once, only for a tenant that gained a row. customer_admin gets
-- its pre-P5 portal grants too, because a tenant with rows reads no code default for a role that has no row.
-- tools/seed-zitadel/src/p5-migration-parity.test.ts pins this list to DEFAULT_ROLE_PERMISSIONS.
-- ---------------------------------------------------------------------------------------------------------------
LOCK TABLE app.role_permissions IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
  target record;
  inserted_rows integer;
BEGIN
  FOR target IN
    SELECT org.tenant_id, org.id AS organization_id
    FROM app.organizations org
    WHERE org.is_default
      AND EXISTS (SELECT 1 FROM app.role_permissions rp WHERE rp.tenant_id = org.tenant_id)
    ORDER BY org.tenant_id
  LOOP
    PERFORM set_config('bos.organization_id', target.organization_id::text, true);

    INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope, seeded)
    SELECT target.tenant_id, grants.role_key, grants.permission, grants.scope, true
    FROM (VALUES
      ('founder', 'project.handover.read', 'all'),
      ('founder', 'project.handover.write', 'all'),
      ('founder', 'project.handover.submit', 'all'),
      ('founder', 'project.handover.decide', 'all'),
      ('founder', 'project.read', 'all'),
      ('founder', 'project.create', 'all'),
      ('founder', 'project.write', 'all'),
      ('founder', 'project.activate', 'all'),
      ('founder', 'project.hold', 'all'),
      ('founder', 'project.reassign_pm', 'all'),
      ('founder', 'project.cost.read', 'all'),
      ('founder', 'project.budget.read', 'all'),
      ('founder', 'project.budget.write', 'all'),
      ('founder', 'project.budget.submit', 'all'),
      ('founder', 'project.milestone.write', 'all'),
      ('founder', 'project.close', 'all'),
      ('founder', 'pm.work_item.read', 'all'),
      ('founder', 'pm.work_item.write', 'all'),
      ('founder', 'pm.work_item.assign', 'all'),
      ('founder', 'pm.work_item.progress', 'all'),
      ('founder', 'pm.state.write', 'all'),
      ('founder', 'pm.label.write', 'all'),
      ('founder', 'pm.cycle.write', 'all'),
      ('founder', 'pm.view.write', 'all'),
      ('founder', 'timesheet.read', 'all'),
      ('founder', 'timesheet.write', 'all'),
      ('founder', 'timesheet.submit', 'all'),
      ('founder', 'timesheet.cost.read', 'all'),
      ('founder', 'cost_rate.read', 'all'),
      ('founder', 'cost_rate.write', 'all'),
      ('founder', 'change_request.read', 'all'),
      ('founder', 'change_request.create', 'all'),
      ('founder', 'change_request.assess', 'all'),
      ('founder', 'change_request.submit', 'all'),
      ('founder', 'change_request.apply', 'all'),
      ('founder', 'uat.read', 'all'),
      ('founder', 'uat.write', 'all'),
      ('founder', 'uat.submit', 'all'),
      ('founder', 'uat.waiver.request', 'all'),
      ('founder', 'portal.project.read', 'all'),
      ('founder', 'portal.project.comment', 'all'),
      ('founder', 'portal.document.upload', 'all'),
      ('founder', 'portal.change_request.submit', 'all'),
      ('founder', 'portal.change_request.approve', 'all'),
      ('founder', 'portal.uat.sign_off', 'all'),
      ('founder', 'portal.users.manage', 'all'),
      ('management', 'project.read', 'all'),
      ('management', 'pm.work_item.read', 'all'),
      ('management', 'pm.work_item.progress', 'own'),
      ('management', 'timesheet.read', 'all'),
      ('management', 'timesheet.write', 'own'),
      ('management', 'timesheet.submit', 'own'),
      ('management', 'project.handover.read', 'all'),
      ('management', 'project.budget.read', 'all'),
      ('management', 'change_request.read', 'all'),
      ('management', 'uat.read', 'all'),
      ('management', 'project.cost.read', 'all'),
      ('management', 'timesheet.cost.read', 'all'),
      ('management', 'cost_rate.read', 'all'),
      ('management', 'cost_rate.write', 'all'),
      ('management', 'project.create', 'all'),
      ('management', 'project.reassign_pm', 'all'),
      ('finance', 'project.read', 'all'),
      ('finance', 'pm.work_item.read', 'all'),
      ('finance', 'pm.work_item.progress', 'own'),
      ('finance', 'timesheet.read', 'all'),
      ('finance', 'timesheet.write', 'own'),
      ('finance', 'timesheet.submit', 'own'),
      ('finance', 'project.handover.read', 'all'),
      ('finance', 'project.budget.read', 'all'),
      ('finance', 'change_request.read', 'all'),
      ('finance', 'uat.read', 'all'),
      ('finance', 'project.cost.read', 'all'),
      ('finance', 'timesheet.cost.read', 'all'),
      ('finance', 'cost_rate.read', 'all'),
      ('finance', 'cost_rate.write', 'all'),
      ('finance', 'change_request.apply', 'all'),
      ('accountant', 'project.read', 'all'),
      ('accountant', 'pm.work_item.read', 'all'),
      ('accountant', 'pm.work_item.progress', 'own'),
      ('accountant', 'timesheet.read', 'own'),
      ('accountant', 'timesheet.write', 'own'),
      ('accountant', 'timesheet.submit', 'own'),
      ('accountant', 'project.handover.read', 'all'),
      ('accountant', 'project.budget.read', 'all'),
      ('accountant', 'change_request.read', 'all'),
      ('accountant', 'uat.read', 'all'),
      ('accountant', 'change_request.apply', 'all'),
      ('sales', 'project.read', 'own'),
      ('sales', 'pm.work_item.read', 'own'),
      ('sales', 'pm.work_item.progress', 'own'),
      ('sales', 'timesheet.read', 'own'),
      ('sales', 'timesheet.write', 'own'),
      ('sales', 'timesheet.submit', 'own'),
      ('sales', 'project.handover.read', 'own'),
      ('sales', 'project.handover.write', 'own'),
      ('sales', 'project.handover.submit', 'own'),
      ('marketing', 'project.read', 'own'),
      ('marketing', 'pm.work_item.read', 'own'),
      ('marketing', 'pm.work_item.progress', 'own'),
      ('marketing', 'timesheet.read', 'own'),
      ('marketing', 'timesheet.write', 'own'),
      ('marketing', 'timesheet.submit', 'own'),
      ('customer_user', 'portal.project.read', 'customer_org'),
      ('customer_user', 'portal.project.comment', 'customer_org'),
      ('customer_user', 'portal.document.upload', 'customer_org'),
      ('customer_user', 'portal.change_request.submit', 'customer_org'),
      ('customer_admin', 'portal.quotation.read', 'customer_org'),
      ('customer_admin', 'portal.quotation.respond', 'customer_org'),
      ('customer_admin', 'portal.invoice.read', 'customer_org'),
      ('customer_admin', 'portal.payment.submit', 'customer_org'),
      ('customer_admin', 'portal.project.read', 'customer_org'),
      ('customer_admin', 'portal.project.comment', 'customer_org'),
      ('customer_admin', 'portal.document.upload', 'customer_org'),
      ('customer_admin', 'portal.change_request.submit', 'customer_org'),
      ('customer_admin', 'portal.change_request.approve', 'customer_org'),
      ('customer_admin', 'portal.uat.sign_off', 'customer_org'),
      ('customer_admin', 'portal.users.manage', 'customer_org'),
      ('pmo', 'project.read', 'all'),
      ('pmo', 'pm.work_item.read', 'all'),
      ('pmo', 'pm.work_item.progress', 'all'),
      ('pmo', 'timesheet.read', 'all'),
      ('pmo', 'timesheet.write', 'own'),
      ('pmo', 'timesheet.submit', 'own'),
      ('pmo', 'project.handover.read', 'all'),
      ('pmo', 'project.handover.decide', 'all'),
      ('pmo', 'project.write', 'all'),
      ('pmo', 'project.activate', 'all'),
      ('pmo', 'project.hold', 'all'),
      ('pmo', 'project.budget.read', 'all'),
      ('pmo', 'project.budget.write', 'all'),
      ('pmo', 'project.budget.submit', 'all'),
      ('pmo', 'project.milestone.write', 'all'),
      ('pmo', 'project.close', 'all'),
      ('pmo', 'pm.work_item.write', 'all'),
      ('pmo', 'pm.work_item.assign', 'all'),
      ('pmo', 'pm.state.write', 'all'),
      ('pmo', 'pm.label.write', 'all'),
      ('pmo', 'pm.cycle.write', 'all'),
      ('pmo', 'pm.view.write', 'all'),
      ('pmo', 'change_request.read', 'all'),
      ('pmo', 'change_request.create', 'all'),
      ('pmo', 'change_request.assess', 'all'),
      ('pmo', 'change_request.submit', 'all'),
      ('pmo', 'uat.read', 'all'),
      ('pmo', 'uat.write', 'all'),
      ('pmo', 'uat.submit', 'all'),
      ('pmo', 'uat.waiver.request', 'all'),
      ('pmo', 'project.handover.write', 'all'),
      ('pmo', 'project.handover.submit', 'all'),
      ('pmo', 'project.create', 'all'),
      ('pmo', 'project.reassign_pm', 'all'),
      ('pmo', 'project.cost.read', 'all'),
      ('operations_head', 'project.read', 'all'),
      ('operations_head', 'pm.work_item.read', 'all'),
      ('operations_head', 'pm.work_item.progress', 'all'),
      ('operations_head', 'timesheet.read', 'all'),
      ('operations_head', 'timesheet.write', 'own'),
      ('operations_head', 'timesheet.submit', 'own'),
      ('operations_head', 'project.handover.read', 'all'),
      ('operations_head', 'project.handover.decide', 'all'),
      ('operations_head', 'project.write', 'all'),
      ('operations_head', 'project.activate', 'all'),
      ('operations_head', 'project.hold', 'all'),
      ('operations_head', 'project.budget.read', 'all'),
      ('operations_head', 'project.budget.write', 'all'),
      ('operations_head', 'project.budget.submit', 'all'),
      ('operations_head', 'project.milestone.write', 'all'),
      ('operations_head', 'project.close', 'all'),
      ('operations_head', 'pm.work_item.write', 'all'),
      ('operations_head', 'pm.work_item.assign', 'all'),
      ('operations_head', 'pm.state.write', 'all'),
      ('operations_head', 'pm.label.write', 'all'),
      ('operations_head', 'pm.cycle.write', 'all'),
      ('operations_head', 'pm.view.write', 'all'),
      ('operations_head', 'change_request.read', 'all'),
      ('operations_head', 'change_request.create', 'all'),
      ('operations_head', 'change_request.assess', 'all'),
      ('operations_head', 'change_request.submit', 'all'),
      ('operations_head', 'uat.read', 'all'),
      ('operations_head', 'uat.write', 'all'),
      ('operations_head', 'uat.submit', 'all'),
      ('operations_head', 'uat.waiver.request', 'all'),
      ('procurement', 'project.read', 'own'),
      ('procurement', 'pm.work_item.read', 'own'),
      ('procurement', 'pm.work_item.progress', 'own'),
      ('procurement', 'timesheet.read', 'own'),
      ('procurement', 'timesheet.write', 'own'),
      ('procurement', 'timesheet.submit', 'own'),
      ('warehouse', 'project.read', 'own'),
      ('warehouse', 'pm.work_item.read', 'own'),
      ('warehouse', 'pm.work_item.progress', 'own'),
      ('warehouse', 'timesheet.read', 'own'),
      ('warehouse', 'timesheet.write', 'own'),
      ('warehouse', 'timesheet.submit', 'own'),
      ('operations_officer', 'project.read', 'own'),
      ('operations_officer', 'pm.work_item.read', 'own'),
      ('operations_officer', 'pm.work_item.progress', 'own'),
      ('operations_officer', 'timesheet.read', 'own'),
      ('operations_officer', 'timesheet.write', 'own'),
      ('operations_officer', 'timesheet.submit', 'own')
    ) AS grants(role_key, permission, scope)
    ON CONFLICT (tenant_id, role_key, permission) DO NOTHING;
    GET DIAGNOSTICS inserted_rows = ROW_COUNT;

    IF inserted_rows > 0 THEN
      INSERT INTO app.authz_versions (tenant_id, version)
      VALUES (target.tenant_id, 1)
      ON CONFLICT (tenant_id) DO UPDATE
        SET version = app.authz_versions.version + 1, updated_at = now();
    END IF;
  END LOOP;
END;
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------------------------
-- Approval workflows: v1 of project_budget (D-P5-09), change_request (US-214, D-P5-08) and uat_waiver (D-P5-12),
-- word-for-word copies of P5_WORKFLOW_SEEDS in apps/api/src/modules/access-settings/access-catalogue.ts, with the AD8
-- split (above NPR 1,000,000 the Founder approves, unless the Founder raised it: then a second Management approver).
-- Per entity, like every workflow (ADR 0027), and only for an entity that already has workflows (one the seed or the
-- API set up); an entity that already has the workflow is left alone, so running it again changes nothing.
-- tools/seed-zitadel/src/p5-migration-parity.test.ts pins these specs to the seed's copies.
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
      (1, 'project_budget', 'Project budget', '{
  "documentType": "project_budget",
  "steps": [
    {
      "id": "management",
      "kind": "role",
      "role": "management",
      "reason": "Base route: Management approves every project budget and budget revision"
    }
  ],
  "rules": [
    {
      "id": "founder",
      "when": {
        "all": [
          {
            "field": "amountNpr",
            "op": "gt",
            "value": "1000000.00"
          },
          {
            "field": "requesterIsFounder",
            "op": "eq",
            "value": false
          }
        ]
      },
      "add": {
        "id": "founder",
        "kind": "role",
        "role": "founder",
        "reason": "Founder approval because the project budget exceeds NPR 1,000,000.00"
      },
      "position": "end",
      "reason": "Project budget of NPR {amountNpr} is above NPR 1,000,000.00"
    },
    {
      "id": "management_second",
      "when": {
        "all": [
          {
            "field": "amountNpr",
            "op": "gt",
            "value": "1000000.00"
          },
          {
            "field": "requesterIsFounder",
            "op": "eq",
            "value": true
          }
        ]
      },
      "add": {
        "id": "management_second",
        "kind": "role",
        "role": "management",
        "reason": "A second Management approval replaces the Founder, who raised this budget (AD8)"
      },
      "position": "end",
      "reason": "The Founder raised this budget, of NPR {amountNpr}, above NPR 1,000,000.00"
    }
  ],
  "distinctApprovers": true,
  "sla": {
    "remindAfterHours": 24,
    "escalateAfterHours": 72,
    "escalateTo": {
      "role": "founder"
    }
  }
}'::jsonb),
      (2, 'change_request', 'Change request', '{
  "documentType": "change_request",
  "steps": [
    {
      "id": "finance",
      "kind": "role",
      "role": "finance",
      "reason": "Base route: Finance checks the commercial impact of the change request"
    }
  ],
  "rules": [
    {
      "id": "management",
      "when": {
        "field": "amountNpr",
        "op": "gt",
        "value": "100000.00"
      },
      "add": {
        "id": "management",
        "kind": "role",
        "role": "management",
        "reason": "Management approval because the change request exceeds NPR 100,000.00"
      },
      "position": "end",
      "reason": "Change request of NPR {amountNpr} is above NPR 100,000.00"
    },
    {
      "id": "founder",
      "when": {
        "all": [
          {
            "field": "amountNpr",
            "op": "gt",
            "value": "1000000.00"
          },
          {
            "field": "requesterIsFounder",
            "op": "eq",
            "value": false
          }
        ]
      },
      "add": {
        "id": "founder",
        "kind": "role",
        "role": "founder",
        "reason": "Founder approval because the change request exceeds NPR 1,000,000.00"
      },
      "position": "end",
      "reason": "Change request of NPR {amountNpr} is above NPR 1,000,000.00"
    },
    {
      "id": "management_second",
      "when": {
        "all": [
          {
            "field": "amountNpr",
            "op": "gt",
            "value": "1000000.00"
          },
          {
            "field": "requesterIsFounder",
            "op": "eq",
            "value": true
          }
        ]
      },
      "add": {
        "id": "management_second",
        "kind": "role",
        "role": "management",
        "reason": "A second Management approval replaces the Founder, who raised this change request (AD8)"
      },
      "position": "end",
      "reason": "The Founder raised this change request, of NPR {amountNpr}, above NPR 1,000,000.00"
    }
  ],
  "distinctApprovers": true,
  "sla": {
    "remindAfterHours": 24,
    "escalateAfterHours": 72,
    "escalateTo": {
      "role": "management"
    }
  }
}'::jsonb),
      (3, 'uat_waiver', 'Acceptance testing waiver', '{
  "documentType": "uat_waiver",
  "steps": [
    {
      "id": "management",
      "kind": "role",
      "role": "management",
      "reason": "Base route: Management decides whether open critical findings may be waived"
    }
  ],
  "rules": [
    {
      "id": "founder",
      "when": {
        "all": [
          {
            "field": "amountNpr",
            "op": "gt",
            "value": "1000000.00"
          },
          {
            "field": "requesterIsFounder",
            "op": "eq",
            "value": false
          }
        ]
      },
      "add": {
        "id": "founder",
        "kind": "role",
        "role": "founder",
        "reason": "Founder approval because the billing it unblocks exceeds NPR 1,000,000.00"
      },
      "position": "end",
      "reason": "Billing unblocked of NPR {amountNpr} is above NPR 1,000,000.00"
    },
    {
      "id": "management_second",
      "when": {
        "all": [
          {
            "field": "amountNpr",
            "op": "gt",
            "value": "1000000.00"
          },
          {
            "field": "requesterIsFounder",
            "op": "eq",
            "value": true
          }
        ]
      },
      "add": {
        "id": "management_second",
        "kind": "role",
        "role": "management",
        "reason": "A second Management approval replaces the Founder, who asked for this waiver (AD8)"
      },
      "position": "end",
      "reason": "The Founder asked for this waiver, of NPR {amountNpr}, above NPR 1,000,000.00"
    }
  ],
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
