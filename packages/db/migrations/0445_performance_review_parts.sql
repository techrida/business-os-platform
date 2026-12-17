-- 0445_performance_review_parts (P7 unit H25): the written parts of a performance review (self-review, manager
-- evaluation, project-manager feedback, HR addendum) and the review's goals. An invitation to a project manager is
-- a draft pm_feedback part; there is no invitation table. answers is redacted from the audit trail. The freeze after
-- finalise is H26's (0460). Names are mirrored in src/schema/performance-reviews.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."performance_review_parts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"part_kind" text NOT NULL,
	"author_employee_id" uuid NOT NULL,
	"project_id" uuid,
	"answers" jsonb DEFAULT '{}'::jsonb,
	"status" text DEFAULT 'draft' NOT NULL,
	"submitted_at" timestamp with time zone,
	"answers_purged_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_review_parts_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "performance_review_parts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_review_parts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "performance_review_parts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "performance_review_parts_review_fk" FOREIGN KEY ("tenant_id", "organization_id", "review_id") REFERENCES "app"."performance_reviews"("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_review_parts_author_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "author_employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_review_parts_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_review_parts_part_kind_check" CHECK ("part_kind" in ('self', 'manager', 'pm_feedback', 'addendum')),
	CONSTRAINT "performance_review_parts_status_check" CHECK ("status" in ('draft', 'submitted')),
	CONSTRAINT "performance_review_parts_project_check" CHECK (("part_kind" = 'pm_feedback') = ("project_id" IS NOT NULL)),
	CONSTRAINT "performance_review_parts_submitted_check" CHECK (("status" = 'submitted') = ("submitted_at" IS NOT NULL)),
	CONSTRAINT "performance_review_parts_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "performance_review_parts_author_unique" ON "app"."performance_review_parts" USING btree ("tenant_id", "organization_id", "review_id", "part_kind", "author_employee_id", COALESCE("project_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "part_kind" <> 'addendum';
--> statement-breakpoint
CREATE INDEX "performance_review_parts_tenant_org_review_idx" ON "app"."performance_review_parts" USING btree ("tenant_id", "organization_id", "review_id");
--> statement-breakpoint
CREATE INDEX "performance_review_parts_tenant_org_author_idx" ON "app"."performance_review_parts" USING btree ("tenant_id", "organization_id", "author_employee_id");
--> statement-breakpoint
CREATE TABLE "app"."performance_goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"title" text NOT NULL,
	"measure" text,
	"target" text,
	"weight" numeric(5, 2),
	"status" text DEFAULT 'proposed' NOT NULL,
	"self_score" numeric(4, 2),
	"manager_score" numeric(4, 2),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_goals_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "performance_goals_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_goals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "performance_goals_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "performance_goals_review_fk" FOREIGN KEY ("tenant_id", "organization_id", "review_id") REFERENCES "app"."performance_reviews"("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_goals_status_check" CHECK ("status" in ('proposed', 'agreed', 'dropped')),
	CONSTRAINT "performance_goals_weight_check" CHECK ("weight" IS NULL OR "weight" BETWEEN 0 AND 100),
	CONSTRAINT "performance_goals_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 300),
	CONSTRAINT "performance_goals_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "performance_goals_tenant_org_review_idx" ON "app"."performance_goals" USING btree ("tenant_id", "organization_id", "review_id", "sort_order");
--> statement-breakpoint
SELECT audit.attach('app.performance_review_parts', ARRAY['answers']);
--> statement-breakpoint
SELECT audit.attach('app.performance_goals');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.performance_review_parts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.performance_goals');
