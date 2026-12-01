-- 0225_p5_pm_execution: project management work (US-209, D-P5-04, D-P5-14), shaped on Plane Community Edition
-- v1.5.1's relational model (AGPL-3.0, like this repository; apps/api/plane/db/models state.py, label.py, cycle.py,
-- issue.py and view.py): states in five groups, labels (nested), cycles, work items ordered by a fractional sort
-- order, their assignees, labels, relations, cycle membership and comments, and saved views. Business OS stays the
-- system of record: these are its own tables, not a link to a Plane server. Customers never see work items.
--
-- Every table is entity-owned (ADR 0027) and belongs to one project of 0224: a child row repeats project_id and
-- points through (tenant_id, organization_id, project_id, x), so a work item's state, parent, milestone, labels,
-- relations and cycle are always of its own project, and an assignee is always on the project team
-- (pm_work_item_assignees_team_member_fk). sort_order and sequence are double precision, as Plane's FloatField: a
-- drop between two items takes their midpoint without renumbering the rest; NaN and infinity are refused.
--
-- Every table is audited (audit.attach). No GRANT (0008's default privileges). version and updated_at are set by the
-- API. Runs as bos_owner, split at the breakpoint comments. Names are mirrored in src/schema/pm.ts.

-- Plane's State: one of five groups. Every project gets one per group (DEFAULT_PM_STATES); one is the default.
CREATE TABLE "app"."pm_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"group" text NOT NULL,
	"color" text NOT NULL,
	"sequence" double precision DEFAULT 65535 NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_states_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "pm_states_tenant_org_project_id_unique" UNIQUE("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_states_tenant_org_project_name_unique" UNIQUE("tenant_id", "organization_id", "project_id", "name"),
	CONSTRAINT "pm_states_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "pm_states_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "pm_states_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "pm_states_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 100),
	CONSTRAINT "pm_states_group_check" CHECK ("group" in ('backlog', 'unstarted', 'started', 'completed', 'cancelled')),
	CONSTRAINT "pm_states_color_check" CHECK ("color" ~ '^#[0-9A-Fa-f]{6}$'),
	CONSTRAINT "pm_states_sequence_check" CHECK ("sequence" > '-Infinity'::float8 AND "sequence" < 'Infinity'::float8),
	CONSTRAINT "pm_states_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "pm_states_one_default_per_project" ON "app"."pm_states" USING btree ("tenant_id", "organization_id", "project_id") WHERE "is_default";
--> statement-breakpoint

-- Plane's Label: nested through parent_id, always within the project.
CREATE TABLE "app"."pm_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"parent_id" uuid,
	"sort_order" double precision DEFAULT 65535 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_labels_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "pm_labels_tenant_org_project_id_unique" UNIQUE("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_labels_tenant_org_project_name_unique" UNIQUE("tenant_id", "organization_id", "project_id", "name"),
	CONSTRAINT "pm_labels_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "pm_labels_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "pm_labels_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "pm_labels_parent_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "parent_id") REFERENCES "app"."pm_labels"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_labels_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 100),
	CONSTRAINT "pm_labels_color_check" CHECK ("color" ~ '^#[0-9A-Fa-f]{6}$'),
	CONSTRAINT "pm_labels_parent_check" CHECK ("parent_id" IS DISTINCT FROM "id"),
	CONSTRAINT "pm_labels_sort_order_check" CHECK ("sort_order" > '-Infinity'::float8 AND "sort_order" < 'Infinity'::float8),
	CONSTRAINT "pm_labels_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint

-- Plane's Cycle: a time box of work items.
CREATE TABLE "app"."pm_cycles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"start_date" date,
	"end_date" date,
	"owned_by" uuid NOT NULL,
	"sort_order" double precision DEFAULT 65535 NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_cycles_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "pm_cycles_tenant_org_project_id_unique" UNIQUE("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_cycles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "pm_cycles_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "pm_cycles_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "pm_cycles_owned_by_user_fk" FOREIGN KEY ("tenant_id", "owned_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "pm_cycles_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 200),
	CONSTRAINT "pm_cycles_dates_check" CHECK ("start_date" IS NULL OR "end_date" IS NULL OR "start_date" <= "end_date"),
	CONSTRAINT "pm_cycles_sort_order_check" CHECK ("sort_order" > '-Infinity'::float8 AND "sort_order" < 'Infinity'::float8),
	CONSTRAINT "pm_cycles_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint

-- Plane's Issue, called a work item. sequence_id is the per-project number shown as <project code>-<n>. A milestone
-- link is a milestone of the same project.
CREATE TABLE "app"."pm_work_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"sequence_id" integer NOT NULL,
	"name" text NOT NULL,
	"description_html" text DEFAULT '' NOT NULL,
	"description_stripped" text DEFAULT '' NOT NULL,
	"priority" text DEFAULT 'none' NOT NULL,
	"state_id" uuid NOT NULL,
	"parent_id" uuid,
	"milestone_id" uuid,
	"estimate_hours" numeric(7, 2),
	"sort_order" double precision DEFAULT 65535 NOT NULL,
	"start_date" date,
	"target_date" date,
	"completed_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_work_items_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "pm_work_items_tenant_org_project_id_unique" UNIQUE("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_work_items_tenant_org_project_sequence_unique" UNIQUE("tenant_id", "organization_id", "project_id", "sequence_id"),
	CONSTRAINT "pm_work_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "pm_work_items_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "pm_work_items_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "pm_work_items_state_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "state_id") REFERENCES "app"."pm_states"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_work_items_parent_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "parent_id") REFERENCES "app"."pm_work_items"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_work_items_milestone_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "milestone_id") REFERENCES "app"."project_milestones"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_work_items_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "pm_work_items_sequence_check" CHECK ("sequence_id" >= 1),
	CONSTRAINT "pm_work_items_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 500),
	CONSTRAINT "pm_work_items_priority_check" CHECK ("priority" in ('urgent', 'high', 'medium', 'low', 'none')),
	CONSTRAINT "pm_work_items_parent_check" CHECK ("parent_id" IS DISTINCT FROM "id"),
	CONSTRAINT "pm_work_items_sort_order_check" CHECK ("sort_order" > 0 AND "sort_order" < 'Infinity'::float8),
	CONSTRAINT "pm_work_items_estimate_check" CHECK ("estimate_hours" IS NULL OR "estimate_hours" >= 0),
	CONSTRAINT "pm_work_items_dates_check" CHECK ("start_date" IS NULL OR "target_date" IS NULL OR "start_date" <= "target_date"),
	CONSTRAINT "pm_work_items_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "pm_work_items_tenant_org_project_state_sort_idx" ON "app"."pm_work_items" USING btree ("tenant_id", "organization_id", "project_id", "state_id", "sort_order");
--> statement-breakpoint
CREATE INDEX "pm_work_items_tenant_org_project_parent_idx" ON "app"."pm_work_items" USING btree ("tenant_id", "organization_id", "project_id", "parent_id");
--> statement-breakpoint

-- Plane's IssueAssignee: only a member of the project team (US-209).
CREATE TABLE "app"."pm_work_item_assignees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_work_item_assignees_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "pm_work_item_assignees_tenant_org_item_user_unique" UNIQUE("tenant_id", "organization_id", "work_item_id", "user_id"),
	CONSTRAINT "pm_work_item_assignees_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "pm_work_item_assignees_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "pm_work_item_assignees_work_item_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "work_item_id") REFERENCES "app"."pm_work_items"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_work_item_assignees_team_member_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "user_id") REFERENCES "app"."project_team_members"("tenant_id", "organization_id", "project_id", "user_id")
);
--> statement-breakpoint
CREATE INDEX "pm_work_item_assignees_tenant_user_idx" ON "app"."pm_work_item_assignees" USING btree ("tenant_id", "user_id");
--> statement-breakpoint

-- Plane's IssueLabel.
CREATE TABLE "app"."pm_work_item_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_work_item_labels_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "pm_work_item_labels_tenant_org_item_label_unique" UNIQUE("tenant_id", "organization_id", "work_item_id", "label_id"),
	CONSTRAINT "pm_work_item_labels_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "pm_work_item_labels_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "pm_work_item_labels_work_item_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "work_item_id") REFERENCES "app"."pm_work_items"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_work_item_labels_label_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "label_id") REFERENCES "app"."pm_labels"("tenant_id", "organization_id", "project_id", "id")
);
--> statement-breakpoint

-- Plane's IssueRelation: one relation per ordered pair of items of the same project, never an item with itself.
CREATE TABLE "app"."pm_work_item_relations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	"related_work_item_id" uuid NOT NULL,
	"relation_type" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_work_item_relations_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "pm_work_item_relations_tenant_org_pair_unique" UNIQUE("tenant_id", "organization_id", "work_item_id", "related_work_item_id"),
	CONSTRAINT "pm_work_item_relations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "pm_work_item_relations_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "pm_work_item_relations_work_item_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "work_item_id") REFERENCES "app"."pm_work_items"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_work_item_relations_related_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "related_work_item_id") REFERENCES "app"."pm_work_items"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_work_item_relations_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "pm_work_item_relations_type_check" CHECK ("relation_type" in ('blocked_by', 'relates_to', 'duplicate', 'start_before', 'finish_before')),
	CONSTRAINT "pm_work_item_relations_self_check" CHECK ("work_item_id" <> "related_work_item_id")
);
--> statement-breakpoint
CREATE INDEX "pm_work_item_relations_tenant_org_related_idx" ON "app"."pm_work_item_relations" USING btree ("tenant_id", "organization_id", "related_work_item_id");
--> statement-breakpoint

-- Plane's CycleIssue: a work item is in at most one cycle.
CREATE TABLE "app"."pm_cycle_work_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_cycle_work_items_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "pm_cycle_work_items_tenant_org_item_unique" UNIQUE("tenant_id", "organization_id", "work_item_id"),
	CONSTRAINT "pm_cycle_work_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "pm_cycle_work_items_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "pm_cycle_work_items_cycle_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "cycle_id") REFERENCES "app"."pm_cycles"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_cycle_work_items_work_item_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "work_item_id") REFERENCES "app"."pm_work_items"("tenant_id", "organization_id", "project_id", "id")
);
--> statement-breakpoint
CREATE INDEX "pm_cycle_work_items_tenant_org_cycle_idx" ON "app"."pm_cycle_work_items" USING btree ("tenant_id", "organization_id", "cycle_id");
--> statement-breakpoint

-- Plane's IssueComment: an assignee's progress notes (pm.work_item.progress). Internal only.
CREATE TABLE "app"."pm_work_item_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"comment_html" text NOT NULL,
	"comment_stripped" text DEFAULT '' NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_work_item_comments_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "pm_work_item_comments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "pm_work_item_comments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "pm_work_item_comments_work_item_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "work_item_id") REFERENCES "app"."pm_work_items"("tenant_id", "organization_id", "project_id", "id"),
	CONSTRAINT "pm_work_item_comments_author_user_fk" FOREIGN KEY ("tenant_id", "author_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "pm_work_item_comments_body_check" CHECK (length(btrim("comment_html")) BETWEEN 1 AND 200000)
);
--> statement-breakpoint
CREATE INDEX "pm_work_item_comments_tenant_org_item_idx" ON "app"."pm_work_item_comments" USING btree ("tenant_id", "organization_id", "work_item_id", "created_at");
--> statement-breakpoint

-- Plane's IssueView, for one project's work items (PmSavedViewDto.projectId; P5 has no entity-wide views). filters
-- is the allowlisted filter map (PmViewFilters), display_filters the layout and grouping (PmDisplayFilters), whose
-- layout must be present and one of PM_LAYOUTS. A shared view is visible to the project; a locked one is changed only
-- by its owner.
CREATE TABLE "app"."pm_saved_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"display_filters" jsonb NOT NULL,
	"display_properties" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"is_locked" boolean DEFAULT false NOT NULL,
	"sort_order" double precision DEFAULT 65535 NOT NULL,
	"owned_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pm_saved_views_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "pm_saved_views_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "pm_saved_views_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "pm_saved_views_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "pm_saved_views_owned_by_user_fk" FOREIGN KEY ("tenant_id", "owned_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "pm_saved_views_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 200),
	CONSTRAINT "pm_saved_views_json_check" CHECK (jsonb_typeof("filters") = 'object' AND jsonb_typeof("display_filters") = 'object' AND jsonb_typeof("display_properties") = 'object'),
	CONSTRAINT "pm_saved_views_layout_check" CHECK (("display_filters"->>'layout' in ('kanban', 'list', 'spreadsheet', 'calendar', 'gantt')) IS TRUE),
	CONSTRAINT "pm_saved_views_sort_order_check" CHECK ("sort_order" > '-Infinity'::float8 AND "sort_order" < 'Infinity'::float8),
	CONSTRAINT "pm_saved_views_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "pm_saved_views_tenant_org_project_idx" ON "app"."pm_saved_views" USING btree ("tenant_id", "organization_id", "project_id");
--> statement-breakpoint

-- 0224 left the timesheet's work item open: an entry's work item is a work item of the entry's own project.
-- MATCH SIMPLE: not checked while work_item_id is NULL.
ALTER TABLE "app"."timesheet_entries" ADD CONSTRAINT "timesheet_entries_work_item_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id", "work_item_id") REFERENCES "app"."pm_work_items"("tenant_id", "organization_id", "project_id", "id");
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------------------------
-- Audit: every write to these tables lands in the hash chain.
-- ---------------------------------------------------------------------------------------------------------------
SELECT audit.attach('app.pm_states');
--> statement-breakpoint
SELECT audit.attach('app.pm_labels');
--> statement-breakpoint
SELECT audit.attach('app.pm_cycles');
--> statement-breakpoint
SELECT audit.attach('app.pm_work_items');
--> statement-breakpoint
SELECT audit.attach('app.pm_work_item_assignees');
--> statement-breakpoint
SELECT audit.attach('app.pm_work_item_labels');
--> statement-breakpoint
SELECT audit.attach('app.pm_work_item_relations');
--> statement-breakpoint
SELECT audit.attach('app.pm_cycle_work_items');
--> statement-breakpoint
SELECT audit.attach('app.pm_work_item_comments');
--> statement-breakpoint
SELECT audit.attach('app.pm_saved_views');
