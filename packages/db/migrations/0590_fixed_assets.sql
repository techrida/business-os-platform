-- Fixed asset register (P7 F23): asset classes, assets and their dated holders. No class is seeded. An asset
-- links to the order line, receipt line, receipt serial and bill line it came from. Depreciation and disposal
-- are F24. journal_lines.asset_id (a plain uuid since 0520) gets its foreign key here.
ALTER TABLE "app"."receipt_serials" ADD CONSTRAINT "receipt_serials_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id");
--> statement-breakpoint
CREATE TABLE "app"."asset_classes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"method" text NOT NULL,
	"rate_bp" integer,
	"useful_life_months" integer,
	"residual_pct" numeric(5,2) DEFAULT 0 NOT NULL,
	"is_example" boolean DEFAULT true NOT NULL,
	"signoff_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_classes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "asset_classes_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "asset_classes_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_classes_signoff_fk" FOREIGN KEY ("tenant_id", "organization_id", "signoff_id") REFERENCES "app"."adviser_signoffs"("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_classes_method_check" CHECK ("method" in ('straight_line', 'diminishing_balance', 'none')),
	CONSTRAINT "asset_classes_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "asset_classes_version_check" CHECK ("version" >= 1),
	CONSTRAINT "asset_classes_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "asset_classes_method_check2" CHECK (("method" <> 'straight_line' OR "useful_life_months" > 0) AND ("method" <> 'diminishing_balance' OR "rate_bp" BETWEEN 1 AND 10000)),
	CONSTRAINT "asset_classes_residual_pct_check" CHECK ("residual_pct" BETWEEN 0 AND 100),
	CONSTRAINT "asset_classes_retired_at_check" CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "asset_classes_tenant_org_name_unique" ON "app"."asset_classes" USING btree ("tenant_id", "organization_id", lower("name"));
--> statement-breakpoint
SELECT audit.attach('app.asset_classes');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.asset_classes');
--> statement-breakpoint
REVOKE DELETE ON "app"."asset_classes" FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE "app"."fixed_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text NOT NULL,
	"seq" bigint NOT NULL,
	"fiscal_year" text NOT NULL,
	"name" text NOT NULL,
	"asset_class_id" uuid NOT NULL,
	"acquired_on" date NOT NULL,
	"in_service_on" date,
	"cost" numeric(18,2) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"purchase_order_line_id" uuid,
	"receipt_line_id" uuid,
	"receipt_serial_id" uuid,
	"vendor_bill_line_id" uuid,
	"serial_no" text,
	"location" text,
	"cost_center_id" uuid,
	"project_id" uuid,
	"opening_accumulated" numeric(18,2) DEFAULT 0 NOT NULL,
	"disposed_on" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixed_assets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "fixed_assets_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "fixed_assets_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "fixed_assets_asset_class_fk" FOREIGN KEY ("tenant_id", "organization_id", "asset_class_id") REFERENCES "app"."asset_classes"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fixed_assets_status_check" CHECK ("status" in ('draft', 'active', 'disposed')),
	CONSTRAINT "fixed_assets_purchase_order_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "purchase_order_line_id") REFERENCES "app"."purchase_order_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fixed_assets_receipt_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "receipt_line_id") REFERENCES "app"."receipt_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fixed_assets_receipt_serial_fk" FOREIGN KEY ("tenant_id", "organization_id", "receipt_serial_id") REFERENCES "app"."receipt_serials"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fixed_assets_vendor_bill_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "vendor_bill_line_id") REFERENCES "app"."vendor_bill_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fixed_assets_cost_center_fk" FOREIGN KEY ("tenant_id", "organization_id", "cost_center_id") REFERENCES "app"."cost_centers"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fixed_assets_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "fixed_assets_version_check" CHECK ("version" >= 1),
	CONSTRAINT "fixed_assets_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "fixed_assets_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "seq"),
	CONSTRAINT "fixed_assets_number_format_check" CHECK ("number" LIKE 'FA-%' AND "seq" >= 1),
	CONSTRAINT "fixed_assets_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "fixed_assets_cost_check" CHECK ("cost" > 0 AND "opening_accumulated" >= 0 AND "opening_accumulated" <= "cost"),
	CONSTRAINT "fixed_assets_active_check" CHECK ("status" = 'draft' OR "in_service_on" IS NOT NULL),
	CONSTRAINT "fixed_assets_disposed_check" CHECK (("status" = 'disposed') = ("disposed_on" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "fixed_assets_tenant_org_class_idx" ON "app"."fixed_assets" USING btree ("tenant_id", "organization_id", "asset_class_id");
--> statement-breakpoint
CREATE INDEX "fixed_assets_tenant_org_status_idx" ON "app"."fixed_assets" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_assets_tenant_org_receipt_serial_unique" ON "app"."fixed_assets" USING btree ("tenant_id", "organization_id", "receipt_serial_id") WHERE "receipt_serial_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "fixed_assets_tenant_org_bill_line_idx" ON "app"."fixed_assets" USING btree ("tenant_id", "organization_id", "vendor_bill_line_id") WHERE "vendor_bill_line_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "fixed_assets_tenant_org_receipt_line_idx" ON "app"."fixed_assets" USING btree ("tenant_id", "organization_id", "receipt_line_id") WHERE "receipt_line_id" IS NOT NULL;
--> statement-breakpoint
SELECT audit.attach('app.fixed_assets');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.fixed_assets');
--> statement-breakpoint
REVOKE DELETE ON "app"."fixed_assets" FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE "app"."asset_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"holder_kind" text NOT NULL,
	"holder_id" uuid,
	"holder_label" text,
	"from_date" date NOT NULL,
	"to_date" date,
	"note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_assignments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "asset_assignments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "asset_assignments_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_assignments_asset_fk" FOREIGN KEY ("tenant_id", "organization_id", "asset_id") REFERENCES "app"."fixed_assets"("tenant_id", "organization_id", "id"),
	CONSTRAINT "asset_assignments_holder_kind_check" CHECK ("holder_kind" in ('employee', 'department', 'location')),
	CONSTRAINT "asset_assignments_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "asset_assignments_dates_check" CHECK ("to_date" IS NULL OR "to_date" >= "from_date"),
	CONSTRAINT "asset_assignments_holder_check" CHECK ((('location' = "holder_kind") = ("holder_id" IS NULL)) AND ("holder_kind" <> 'location' OR ("holder_label" IS NOT NULL AND btrim("holder_label") <> '')))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "asset_assignments_tenant_org_asset_open_unique" ON "app"."asset_assignments" USING btree ("tenant_id", "organization_id", "asset_id") WHERE "to_date" IS NULL;
--> statement-breakpoint
CREATE INDEX "asset_assignments_tenant_org_holder_idx" ON "app"."asset_assignments" USING btree ("tenant_id", "organization_id", "holder_kind", "holder_id");
--> statement-breakpoint
SELECT audit.attach('app.asset_assignments');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.asset_assignments');
--> statement-breakpoint
REVOKE DELETE ON "app"."asset_assignments" FROM PUBLIC;
--> statement-breakpoint
ALTER TABLE "app"."journal_lines" ADD CONSTRAINT "journal_lines_asset_fk" FOREIGN KEY ("tenant_id", "organization_id", "asset_id") REFERENCES "app"."fixed_assets"("tenant_id", "organization_id", "id");
--> statement-breakpoint
CREATE FUNCTION "app"."fixed_assets_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'fixed_assets: an asset is never deleted' USING ERRCODE='check_violation', CONSTRAINT='fixed_assets_no_delete'; END IF;
 IF NEW.number IS DISTINCT FROM OLD.number OR NEW.seq IS DISTINCT FROM OLD.seq OR NEW.fiscal_year IS DISTINCT FROM OLD.fiscal_year THEN RAISE EXCEPTION 'fixed_assets: number, seq and fiscal_year are fixed once issued' USING ERRCODE='check_violation', CONSTRAINT='fixed_assets_frozen_check'; END IF;
 IF NOT (OLD.status = NEW.status OR (OLD.status='draft' AND NEW.status='active') OR (OLD.status='active' AND NEW.status='disposed')) THEN RAISE EXCEPTION 'fixed_assets: status moves only draft to active to disposed' USING ERRCODE='check_violation', CONSTRAINT='fixed_assets_status_transition_check'; END IF;
 IF OLD.status <> 'draft' AND (NEW.cost IS DISTINCT FROM OLD.cost OR NEW.opening_accumulated IS DISTINCT FROM OLD.opening_accumulated OR NEW.asset_class_id IS DISTINCT FROM OLD.asset_class_id OR NEW.acquired_on IS DISTINCT FROM OLD.acquired_on OR NEW.purchase_order_line_id IS DISTINCT FROM OLD.purchase_order_line_id OR NEW.receipt_line_id IS DISTINCT FROM OLD.receipt_line_id OR NEW.receipt_serial_id IS DISTINCT FROM OLD.receipt_serial_id OR NEW.vendor_bill_line_id IS DISTINCT FROM OLD.vendor_bill_line_id) THEN RAISE EXCEPTION 'fixed_assets: cost, class, dates and source links are fixed once active' USING ERRCODE='check_violation', CONSTRAINT='fixed_assets_cost_locked_check'; END IF;
 IF OLD.status='disposed' AND (to_jsonb(NEW)-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'updated_at') THEN RAISE EXCEPTION 'fixed_assets: a disposed asset is not changed' USING ERRCODE='check_violation', CONSTRAINT='fixed_assets_disposed_frozen_check'; END IF;
 RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."fixed_assets_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "fixed_assets_guard" BEFORE UPDATE OR DELETE ON "app"."fixed_assets" FOR EACH ROW EXECUTE FUNCTION "app"."fixed_assets_guard"();
--> statement-breakpoint
CREATE FUNCTION "app"."asset_assignments_guard"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'asset_assignments: history is never deleted' USING ERRCODE='check_violation', CONSTRAINT='asset_assignments_no_delete'; END IF;
 IF OLD.to_date IS NOT NULL THEN RAISE EXCEPTION 'asset_assignments: a closed assignment is not changed' USING ERRCODE='check_violation', CONSTRAINT='asset_assignments_closed_check'; END IF;
 IF (to_jsonb(NEW)-'to_date'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'to_date'-'updated_at') THEN RAISE EXCEPTION 'asset_assignments: only to_date may be set, once' USING ERRCODE='check_violation', CONSTRAINT='asset_assignments_frozen_check'; END IF;
 RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."asset_assignments_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "asset_assignments_guard" BEFORE UPDATE OR DELETE ON "app"."asset_assignments" FOR EACH ROW EXECUTE FUNCTION "app"."asset_assignments_guard"();
--> statement-breakpoint
