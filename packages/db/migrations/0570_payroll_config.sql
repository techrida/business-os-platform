-- Payroll configuration (P7 F28): components, their dated formula versions, and dated band tables. All three ship
-- empty and stay marked as examples until the accountant's payroll sign-off. Rows are retired or closed by date,
-- never deleted. F30 adds the guard that freezes a version used by a locked run (0650).
CREATE TABLE "app"."payroll_components" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"calc" text NOT NULL,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_components_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payroll_components_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payroll_components_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_components_kind_check" CHECK ("kind" in ('earning', 'deduction', 'employer_contribution', 'recovery')),
	CONSTRAINT "payroll_components_calc_check" CHECK ("calc" in ('fixed', 'formula', 'input', 'table')),
	CONSTRAINT "payroll_components_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "payroll_components_version_check" CHECK ("version" >= 1),
	CONSTRAINT "payroll_components_code_check" CHECK ("code" ~ '^[A-Za-z][A-Za-z0-9_]*$'),
	CONSTRAINT "payroll_components_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "payroll_components_retired_at_check" CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_components_tenant_org_code_unique" ON "app"."payroll_components" USING btree ("tenant_id","organization_id",lower("code"));
--> statement-breakpoint
SELECT audit.attach('app.payroll_components');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payroll_components');
--> statement-breakpoint
REVOKE DELETE ON "app"."payroll_components" FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE "app"."payroll_component_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"component_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"formula" text,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_example" boolean DEFAULT true NOT NULL,
	"signoff_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_component_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payroll_component_versions_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payroll_component_versions_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_component_versions_component_fk" FOREIGN KEY ("tenant_id", "organization_id", "component_id") REFERENCES "app"."payroll_components"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_component_versions_signoff_fk" FOREIGN KEY ("tenant_id", "organization_id", "signoff_id") REFERENCES "app"."adviser_signoffs"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_component_versions_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "payroll_component_versions_period_check" CHECK ("effective_to" IS NULL OR "effective_to" > "effective_from")
);
--> statement-breakpoint
-- No two versions of one component overlap ('[)': a version may start on the previous one's end date).
ALTER TABLE "app"."payroll_component_versions" ADD CONSTRAINT "payroll_component_versions_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "component_id" WITH =, daterange("effective_from", "effective_to", '[)') WITH &&);
--> statement-breakpoint
SELECT audit.attach('app.payroll_component_versions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payroll_component_versions');
--> statement-breakpoint
REVOKE DELETE ON "app"."payroll_component_versions" FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE "app"."payroll_tables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"key" text NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"dimension" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_example" boolean DEFAULT true NOT NULL,
	"signoff_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_tables_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "payroll_tables_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "payroll_tables_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_tables_signoff_fk" FOREIGN KEY ("tenant_id", "organization_id", "signoff_id") REFERENCES "app"."adviser_signoffs"("tenant_id", "organization_id", "id"),
	CONSTRAINT "payroll_tables_version_check" CHECK ("version" >= 1),
	CONSTRAINT "payroll_tables_tenant_org_key_dimension_from_unique" UNIQUE("tenant_id", "organization_id", "key", "dimension", "effective_from"),
	CONSTRAINT "payroll_tables_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "payroll_tables_period_check" CHECK ("effective_to" IS NULL OR "effective_to" > "effective_from"),
	CONSTRAINT "payroll_tables_rows_check" CHECK (jsonb_typeof("rows") = 'array')
);
--> statement-breakpoint
SELECT audit.attach('app.payroll_tables');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.payroll_tables');
--> statement-breakpoint
REVOKE DELETE ON "app"."payroll_tables" FROM PUBLIC;
