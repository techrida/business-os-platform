-- 0630_report_layouts (P7 unit F26): the lines of the profit and loss, balance sheet and cash flow statements.
-- One active layout per kind and entity; a layout is an example until a statements sign-off covers it.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."report_layouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"is_example" boolean DEFAULT true NOT NULL,
	"signoff_id" uuid,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_layouts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "report_layouts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "report_layouts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "report_layouts_kind_check" CHECK ("kind" in ('profit_and_loss', 'balance_sheet', 'cash_flow')),
	CONSTRAINT "report_layouts_status_check" CHECK ("status" in ('draft', 'active', 'retired')),
	CONSTRAINT "report_layouts_signoff_fk" FOREIGN KEY ("tenant_id", "organization_id", "signoff_id") REFERENCES "app"."adviser_signoffs"("tenant_id", "organization_id", "id"),
	CONSTRAINT "report_layouts_tenant_org_kind_version_unique" UNIQUE("tenant_id", "organization_id", "kind", "version"),
	CONSTRAINT "report_layouts_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "report_layouts_row_version_check" CHECK ("row_version" >= 1),
	CONSTRAINT "report_layouts_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "report_layouts_tenant_org_kind_active_unique" ON "app"."report_layouts" USING btree ("tenant_id","organization_id","kind") WHERE "status" = 'active';
--> statement-breakpoint
SELECT audit.attach('app.report_layouts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.report_layouts');
--> statement-breakpoint
CREATE TABLE "app"."report_layout_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"layout_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"label" text NOT NULL,
	"parent_line_id" uuid,
	"kind" text NOT NULL,
	"selector" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sign" smallint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_layout_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "report_layout_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "report_layout_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "report_layout_lines_layout_fk" FOREIGN KEY ("tenant_id", "organization_id", "layout_id") REFERENCES "app"."report_layouts"("tenant_id", "organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "report_layout_lines_parent_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "parent_line_id") REFERENCES "app"."report_layout_lines"("tenant_id", "organization_id", "id") ON DELETE CASCADE,
	CONSTRAINT "report_layout_lines_kind_check" CHECK ("kind" in ('accounts', 'subtotal', 'formula')),
	CONSTRAINT "report_layout_lines_tenant_org_layout_line_no_unique" UNIQUE("tenant_id", "organization_id", "layout_id", "line_no"),
	CONSTRAINT "report_layout_lines_sign_check" CHECK ("sign" in (1, -1)),
	CONSTRAINT "report_layout_lines_label_check" CHECK (btrim("label") <> ''),
	CONSTRAINT "report_layout_lines_selector_check" CHECK (jsonb_typeof("selector") = 'object')
);
--> statement-breakpoint
SELECT audit.attach('app.report_layout_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.report_layout_lines');
