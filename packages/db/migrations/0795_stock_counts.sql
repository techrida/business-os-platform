-- 0795_stock_counts: stock counts (unit S33). A header per count, one line per item, place and batch, and the
-- serial numbers a counter entered or the system expected. Submit freezes the system quantity; review creates one
-- stock adjustment (source 'count') when there is a variance.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."stock_counts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"scope" jsonb NOT NULL,
	"blind" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"started_at" timestamp with time zone,
	"started_by" uuid,
	"submitted_at" timestamp with time zone,
	"submitted_by" uuid,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" uuid,
	"closed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"adjustment_id" uuid,
	"created_by" uuid NOT NULL,
	"number" text,
	"number_seq" integer,
	"fiscal_year" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_counts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_counts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_counts_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_counts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_counts_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "stock_counts_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "number_seq"),
	CONSTRAINT "stock_counts_tenant_org_adjustment_unique" UNIQUE("tenant_id", "organization_id", "adjustment_id"),
	CONSTRAINT "stock_counts_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_counts_adjustment_fk" FOREIGN KEY ("tenant_id", "organization_id", "adjustment_id") REFERENCES "app"."stock_adjustments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_counts_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_counts_started_by_fk" FOREIGN KEY ("tenant_id", "started_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_counts_submitted_by_fk" FOREIGN KEY ("tenant_id", "submitted_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_counts_reviewed_by_fk" FOREIGN KEY ("tenant_id", "reviewed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_counts_scope_check" CHECK ("scope" ->> 'kind' in ('all', 'locations', 'categories')),
	CONSTRAINT "stock_counts_status_check" CHECK ("status" in ('draft', 'counting', 'submitted', 'adjusting', 'closed', 'cancelled')),
	CONSTRAINT "stock_counts_number_status_check" CHECK ("status" in ('draft', 'cancelled') OR "number" IS NOT NULL),
	CONSTRAINT "stock_counts_adjusting_check" CHECK ("status" <> 'adjusting' OR "adjustment_id" IS NOT NULL),
	CONSTRAINT "stock_counts_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)),
	CONSTRAINT "stock_counts_closed_check" CHECK (("status" = 'closed') = ("closed_at" IS NOT NULL)),
	CONSTRAINT "stock_counts_number_tuple_check" CHECK ((("number" IS NULL) = ("number_seq" IS NULL)) AND (("number" IS NULL) = ("fiscal_year" IS NULL))),
	CONSTRAINT "stock_counts_number_seq_check" CHECK ("number_seq" IS NULL OR "number_seq" >= 1),
	CONSTRAINT "stock_counts_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "stock_counts_tenant_org_status_idx" ON "app"."stock_counts" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
SELECT audit.attach('app.stock_counts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_counts');
--> statement-breakpoint
CREATE TABLE "app"."stock_count_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_count_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"batch_id" uuid,
	"system_quantity" numeric(18, 4),
	"counted_quantity" numeric(18, 4),
	"variance_quantity" numeric(18, 4),
	"variance_value_npr" numeric(18, 2),
	"counted_by" uuid,
	"counted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_count_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_count_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_count_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_count_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_count_lines_tenant_org_count_item_location_batch_unique" UNIQUE NULLS NOT DISTINCT("tenant_id", "organization_id", "stock_count_id", "item_id", "location_id", "batch_id"),
	CONSTRAINT "stock_count_lines_count_fk" FOREIGN KEY ("tenant_id", "organization_id", "stock_count_id") REFERENCES "app"."stock_counts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_count_lines_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_count_lines_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_count_lines_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "item_id", "batch_id") REFERENCES "app"."stock_batches"("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "stock_count_lines_counted_by_fk" FOREIGN KEY ("tenant_id", "counted_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_count_lines_counted_check" CHECK ("counted_quantity" IS NULL OR "counted_quantity" >= 0),
	CONSTRAINT "stock_count_lines_counted_pair_check" CHECK ((("counted_quantity" IS NULL) = ("counted_by" IS NULL)) AND (("counted_quantity" IS NULL) = ("counted_at" IS NULL))),
	CONSTRAINT "stock_count_lines_system_check" CHECK ("system_quantity" IS NULL OR "system_quantity" >= 0),
	CONSTRAINT "stock_count_lines_variance_check" CHECK (("system_quantity" IS NULL) = ("variance_quantity" IS NULL))
);
--> statement-breakpoint
SELECT audit.attach('app.stock_count_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_count_lines');
--> statement-breakpoint
CREATE TABLE "app"."stock_count_serials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_count_line_id" uuid NOT NULL,
	"serial_no" text NOT NULL,
	"serial_id" uuid,
	"match_status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_count_serials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_count_serials_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_count_serials_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_count_serials_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_count_serials_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "stock_count_line_id") REFERENCES "app"."stock_count_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_count_serials_serial_fk" FOREIGN KEY ("tenant_id", "organization_id", "serial_id") REFERENCES "app"."stock_serials"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_count_serials_serial_no_check" CHECK ("serial_no" = btrim("serial_no") AND length("serial_no") BETWEEN 1 AND 100),
	CONSTRAINT "stock_count_serials_match_status_check" CHECK ("match_status" in ('pending', 'matched', 'missing', 'unexpected')),
	CONSTRAINT "stock_count_serials_missing_check" CHECK ("match_status" <> 'missing' OR "serial_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_serials_tenant_line_serial_unique" ON "app"."stock_count_serials" USING btree ("tenant_id","stock_count_line_id",lower("serial_no"));
--> statement-breakpoint
SELECT audit.attach('app.stock_count_serials');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_count_serials');
