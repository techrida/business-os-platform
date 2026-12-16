-- 0800_stock_import_batches: the record of an item or opening stock CSV import (unit S38). A copy of
-- party_import_batches (0176): one row per uploaded file, the checked rows in `rows`, status previewed, then committed
-- or discarded. The file itself is not stored. An opening stock commit links the opening balance adjustment it
-- created. `rows` holds unit values and costs, so the audit trail leaves it out. The table starts empty.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."stock_import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'previewed' NOT NULL,
	"file_name" text NOT NULL,
	"row_count" integer NOT NULL,
	"valid_count" integer NOT NULL,
	"created_count" integer DEFAULT 0 NOT NULL,
	"duplicate_count" integer NOT NULL,
	"error_count" integer NOT NULL,
	"rows" jsonb NOT NULL,
	"warehouse_id" uuid,
	"adjustment_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"committed_by" uuid,
	"committed_at" timestamp with time zone,
	"discarded_at" timestamp with time zone,
	CONSTRAINT "stock_import_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_import_batches_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_import_batches_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_import_batches_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_import_batches_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_import_batches_adjustment_fk" FOREIGN KEY ("tenant_id", "organization_id", "adjustment_id") REFERENCES "app"."stock_adjustments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_import_batches_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_import_batches_committed_by_fk" FOREIGN KEY ("tenant_id", "committed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_import_batches_kind_check" CHECK ("kind" in ('items', 'opening_stock')),
	CONSTRAINT "stock_import_batches_status_check" CHECK ("status" in ('previewed', 'committed', 'discarded')),
	CONSTRAINT "stock_import_batches_warehouse_check" CHECK ("kind" <> 'opening_stock' OR "warehouse_id" IS NOT NULL),
	CONSTRAINT "stock_import_batches_committed_check" CHECK (("status" = 'committed') = ("committed_at" IS NOT NULL) AND ("committed_at" IS NULL) = ("committed_by" IS NULL)),
	CONSTRAINT "stock_import_batches_discarded_check" CHECK (("status" = 'discarded') = ("discarded_at" IS NOT NULL)),
	CONSTRAINT "stock_import_batches_file_name_check" CHECK (btrim("file_name") <> '' AND length("file_name") <= 255),
	CONSTRAINT "stock_import_batches_counts_check" CHECK ("row_count" between 0 and 2000 AND "valid_count" >= 0 AND "created_count" >= 0 AND "duplicate_count" >= 0 AND "error_count" >= 0 AND "row_count" = "valid_count" + "created_count" + "duplicate_count" + "error_count"),
	CONSTRAINT "stock_import_batches_rows_check" CHECK (jsonb_typeof("rows") = 'array' AND jsonb_array_length("rows") = "row_count")
);
--> statement-breakpoint
CREATE INDEX "stock_import_batches_tenant_org_kind_created_idx" ON "app"."stock_import_batches" USING btree ("tenant_id","organization_id","kind","created_at");
--> statement-breakpoint
SELECT audit.attach('app.stock_import_batches', ARRAY['rows']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_import_batches');
