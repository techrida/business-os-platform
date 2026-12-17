-- 0595_salaries (P7 unit F29): salary structures and each person's salary from a date. A salary change waits for
-- approval (document type employee_salary_change); on approval it becomes active and the earlier active row ends.
-- The amounts are redacted in the audit trail.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."salary_structures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"components" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_structures_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "salary_structures_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "salary_structures_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "salary_structures_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "salary_structures_version_check" CHECK ("version" >= 1),
	CONSTRAINT "salary_structures_name_check" CHECK (btrim("name") <> '')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "salary_structures_tenant_org_name_unique" ON "app"."salary_structures" USING btree ("tenant_id","organization_id",lower("name"));
--> statement-breakpoint
SELECT audit.attach('app.salary_structures');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.salary_structures');
--> statement-breakpoint
CREATE TABLE "app"."employee_salaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"structure_id" uuid NOT NULL,
	"amounts" jsonb NOT NULL,
	"status" text DEFAULT 'pending_approval' NOT NULL,
	"approval_request_id" uuid,
	"requested_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_salaries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "employee_salaries_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "employee_salaries_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_salaries_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_salaries_structure_fk" FOREIGN KEY ("tenant_id", "organization_id", "structure_id") REFERENCES "app"."salary_structures"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_salaries_status_check" CHECK ("status" in ('pending_approval', 'active', 'rejected', 'superseded')),
	CONSTRAINT "employee_salaries_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_salaries_requested_by_user_fk" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "employee_salaries_version_check" CHECK ("version" >= 1),
	CONSTRAINT "employee_salaries_period_check" CHECK ("effective_to" IS NULL OR "effective_to" > "effective_from"),
	CONSTRAINT "employee_salaries_amounts_check" CHECK (jsonb_typeof("amounts") = 'array')
);
--> statement-breakpoint
-- No two active salary rows of one person overlap ('[)': the end date is exclusive). btree_gist exists since 0016.
ALTER TABLE "app"."employee_salaries" ADD CONSTRAINT "employee_salaries_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, "employee_id" WITH =, daterange("effective_from", "effective_to", '[)') WITH &&) WHERE ("status" = 'active');
--> statement-breakpoint
CREATE INDEX "employee_salaries_tenant_org_employee_idx" ON "app"."employee_salaries" USING btree ("tenant_id","organization_id","employee_id","effective_from");
--> statement-breakpoint
SELECT audit.attach('app.employee_salaries', ARRAY['amounts']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.employee_salaries');
