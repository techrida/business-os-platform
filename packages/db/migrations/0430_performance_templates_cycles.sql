-- 0430_performance_templates_cycles (P7 unit H24): review templates and their versions (a published version never
-- changes), review cycles, their participants, and the review rows a cycle creates when it opens (H25 and H26 add the
-- parts, goals and later moves). Names are mirrored in src/schema/performance.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."performance_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_templates_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "performance_templates_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "performance_templates_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "performance_templates_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "performance_templates_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "performance_templates_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
	CONSTRAINT "performance_templates_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "performance_templates_tenant_org_active_name_unique" ON "app"."performance_templates" USING btree ("tenant_id", "organization_id", lower(btrim("name"))) WHERE "status" = 'active';
--> statement-breakpoint
CREATE TABLE "app"."performance_template_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"spec" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_template_versions_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "performance_template_versions_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_template_versions_tenant_org_template_no_unique" UNIQUE("tenant_id", "organization_id", "template_id", "version_no"),
	CONSTRAINT "performance_template_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "performance_template_versions_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "performance_template_versions_template_fk" FOREIGN KEY ("tenant_id", "organization_id", "template_id") REFERENCES "app"."performance_templates"("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_template_versions_published_by_user_fk" FOREIGN KEY ("tenant_id", "published_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "performance_template_versions_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "performance_template_versions_status_check" CHECK ("status" in ('draft', 'published')),
	CONSTRAINT "performance_template_versions_published_check" CHECK (("status" = 'published') = ("published_at" IS NOT NULL) AND ("published_at" IS NULL) = ("published_by" IS NULL)),
	CONSTRAINT "performance_template_versions_version_no_check" CHECK ("version_no" >= 1),
	CONSTRAINT "performance_template_versions_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
-- A published version never changes and is never deleted, also by the owner; a draft may be edited or published.
CREATE FUNCTION "app"."performance_template_versions_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF OLD."status" = 'published' THEN
		RAISE EXCEPTION 'a published template version cannot be changed'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'performance_template_versions_immutable_check';
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."performance_template_versions_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "performance_template_versions_guard" BEFORE UPDATE OR DELETE ON "app"."performance_template_versions"
FOR EACH ROW EXECUTE FUNCTION "app"."performance_template_versions_guard"();
--> statement-breakpoint
CREATE TABLE "app"."performance_cycles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"template_version_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"self_due" date,
	"manager_due" date,
	"release_on" date,
	"opened_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_cycles_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "performance_cycles_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_cycles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "performance_cycles_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "performance_cycles_template_version_fk" FOREIGN KEY ("tenant_id", "organization_id", "template_version_id") REFERENCES "app"."performance_template_versions"("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_cycles_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "performance_cycles_status_check" CHECK ("status" in ('draft', 'self_review', 'manager_review', 'moderation', 'released', 'closed', 'discarded')),
	CONSTRAINT "performance_cycles_dates_check" CHECK ("period_end" >= "period_start"),
	CONSTRAINT "performance_cycles_closed_check" CHECK (("status" = 'closed') = ("closed_at" IS NOT NULL)),
	CONSTRAINT "performance_cycles_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 160),
	CONSTRAINT "performance_cycles_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "performance_cycles_tenant_org_status_idx" ON "app"."performance_cycles" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
CREATE TABLE "app"."performance_cycle_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_cycle_participants_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "performance_cycle_participants_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_cycle_participants_tenant_org_cycle_employee_unique" UNIQUE("tenant_id", "organization_id", "cycle_id", "employee_id"),
	CONSTRAINT "performance_cycle_participants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "performance_cycle_participants_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "performance_cycle_participants_cycle_fk" FOREIGN KEY ("tenant_id", "organization_id", "cycle_id") REFERENCES "app"."performance_cycles"("tenant_id", "organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "performance_cycle_participants_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_cycle_participants_added_by_user_fk" FOREIGN KEY ("tenant_id", "added_by") REFERENCES "app"."users"("tenant_id", "id")
);
--> statement-breakpoint
CREATE TABLE "app"."performance_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"manager_employee_id" uuid,
	"status" text DEFAULT 'not_started' NOT NULL,
	"manager_rating" numeric(4, 2),
	"final_rating" numeric(4, 2),
	"moderation_note" text,
	"moderated_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	"acknowledgement_comment" text,
	"employee_disagrees" boolean DEFAULT false NOT NULL,
	"finalised_at" timestamp with time zone,
	"finalise_reason" text,
	"content_sha256" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_reviews_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "performance_reviews_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_reviews_tenant_org_cycle_employee_unique" UNIQUE("tenant_id", "organization_id", "cycle_id", "employee_id"),
	CONSTRAINT "performance_reviews_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "performance_reviews_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "performance_reviews_cycle_fk" FOREIGN KEY ("tenant_id", "organization_id", "cycle_id") REFERENCES "app"."performance_cycles"("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_reviews_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_reviews_manager_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "manager_employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "performance_reviews_status_check" CHECK ("status" in ('not_started', 'self_submitted', 'manager_submitted', 'moderated', 'released', 'acknowledged', 'finalised')),
	CONSTRAINT "performance_reviews_finalised_at_check" CHECK (("status" = 'finalised') = ("finalised_at" IS NOT NULL) AND ("finalised_at" IS NULL) = ("content_sha256" IS NULL)),
	CONSTRAINT "performance_reviews_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "performance_reviews_tenant_org_employee_idx" ON "app"."performance_reviews" USING btree ("tenant_id", "organization_id", "employee_id");
--> statement-breakpoint
CREATE INDEX "performance_reviews_tenant_org_manager_idx" ON "app"."performance_reviews" USING btree ("tenant_id", "organization_id", "manager_employee_id");
--> statement-breakpoint
SELECT audit.attach('app.performance_templates');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.performance_templates');
--> statement-breakpoint
SELECT audit.attach('app.performance_template_versions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.performance_template_versions');
--> statement-breakpoint
SELECT audit.attach('app.performance_cycles');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.performance_cycles');
--> statement-breakpoint
SELECT audit.attach('app.performance_cycle_participants');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.performance_cycle_participants');
--> statement-breakpoint
SELECT audit.attach('app.performance_reviews', ARRAY['moderation_note']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.performance_reviews');
