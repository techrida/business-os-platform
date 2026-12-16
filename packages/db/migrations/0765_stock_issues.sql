-- 0765_stock_issues: stock issued to a project, for internal use or as a fixed asset (unit S30); the lines; the
-- serial units of each line. A posted issue is undone by a new issue that names it in reverses_issue_id.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."stock_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"project_id" uuid,
	"cost_center_id" uuid,
	"department_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"reverses_issue_id" uuid,
	"reason" text,
	"occurred_on" date,
	"posted_at" timestamp with time zone,
	"posted_by" uuid,
	"created_by" uuid NOT NULL,
	"number" text,
	"number_seq" integer,
	"fiscal_year" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_issues_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_issues_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_issues_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_issues_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issues_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "stock_issues_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "number_seq"),
	CONSTRAINT "stock_issues_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issues_cost_center_fk" FOREIGN KEY ("tenant_id", "organization_id", "cost_center_id") REFERENCES "app"."cost_centers"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issues_department_fk" FOREIGN KEY ("tenant_id", "organization_id", "department_id") REFERENCES "app"."departments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issues_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issues_reverses_fk" FOREIGN KEY ("tenant_id", "organization_id", "reverses_issue_id") REFERENCES "app"."stock_issues"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issues_posted_by_fk" FOREIGN KEY ("tenant_id", "posted_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_issues_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_issues_purpose_check" CHECK ("purpose" in ('project', 'internal_use', 'fixed_asset')),
	CONSTRAINT "stock_issues_status_check" CHECK ("status" in ('draft', 'posted', 'discarded')),
	CONSTRAINT "stock_issues_project_check" CHECK ("purpose" <> 'project' OR "project_id" IS NOT NULL),
	CONSTRAINT "stock_issues_posted_check" CHECK (("status" = 'posted') = ("posted_at" IS NOT NULL) AND ("posted_at" IS NULL) = ("posted_by" IS NULL) AND ("posted_at" IS NULL) = ("occurred_on" IS NULL)),
	CONSTRAINT "stock_issues_number_status_check" CHECK ("status" <> 'posted' OR "number" IS NOT NULL),
	CONSTRAINT "stock_issues_reversal_reason_check" CHECK ("reverses_issue_id" IS NULL OR ("reason" IS NOT NULL AND btrim("reason") <> '')),
	CONSTRAINT "stock_issues_number_tuple_check" CHECK (("number" IS NULL) = ("number_seq" IS NULL) AND ("number" IS NULL) = ("fiscal_year" IS NULL)),
	CONSTRAINT "stock_issues_number_seq_check" CHECK ("number_seq" IS NULL OR "number_seq" >= 1),
	CONSTRAINT "stock_issues_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "stock_issues_tenant_org_status_idx" ON "app"."stock_issues" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
CREATE INDEX "stock_issues_tenant_org_project_idx" ON "app"."stock_issues" USING btree ("tenant_id","organization_id","project_id");
--> statement-breakpoint
SELECT audit.attach('app.stock_issues');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_issues');
--> statement-breakpoint
CREATE TABLE "app"."stock_issue_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_issue_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"batch_id" uuid,
	"quantity" numeric(18, 4) NOT NULL,
	"cost_npr" numeric(18, 2),
	"reverses_issue_line_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_issue_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_issue_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_issue_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_issue_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issue_lines_tenant_org_issue_line_no_unique" UNIQUE("tenant_id", "organization_id", "stock_issue_id", "line_no"),
	CONSTRAINT "stock_issue_lines_issue_fk" FOREIGN KEY ("tenant_id", "organization_id", "stock_issue_id") REFERENCES "app"."stock_issues"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issue_lines_reverses_fk" FOREIGN KEY ("tenant_id", "organization_id", "reverses_issue_line_id") REFERENCES "app"."stock_issue_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issue_lines_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_issue_lines_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issue_lines_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "item_id", "batch_id") REFERENCES "app"."stock_batches"("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "stock_issue_lines_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "stock_issue_lines_cost_check" CHECK ("cost_npr" IS NULL OR "cost_npr" >= 0)
);
--> statement-breakpoint
SELECT audit.attach('app.stock_issue_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_issue_lines');
--> statement-breakpoint
CREATE TABLE "app"."stock_issue_serials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_issue_line_id" uuid NOT NULL,
	"serial_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_issue_serials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_issue_serials_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_issue_serials_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_issue_serials_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issue_serials_tenant_line_serial_unique" UNIQUE("tenant_id", "stock_issue_line_id", "serial_id"),
	CONSTRAINT "stock_issue_serials_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "stock_issue_line_id") REFERENCES "app"."stock_issue_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_issue_serials_serial_fk" FOREIGN KEY ("tenant_id", "organization_id", "serial_id") REFERENCES "app"."stock_serials"("tenant_id", "organization_id", "id")
);
--> statement-breakpoint
SELECT audit.attach('app.stock_issue_serials');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_issue_serials');
