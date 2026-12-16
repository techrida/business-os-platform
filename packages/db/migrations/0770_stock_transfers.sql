-- 0770_stock_transfers: stock moved between locations of one warehouse or between warehouses of one entity
-- (unit S31); the lines; the serial units of each line. Value never changes; no posting.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."stock_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"from_warehouse_id" uuid NOT NULL,
	"to_warehouse_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"note" text,
	"dispatched_on" date,
	"dispatched_at" timestamp with time zone,
	"dispatched_by" uuid,
	"received_on" date,
	"received_at" timestamp with time zone,
	"received_by" uuid,
	"cancelled_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"number" text,
	"number_seq" integer,
	"fiscal_year" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_transfers_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_transfers_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_transfers_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_transfers_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "stock_transfers_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "number_seq"),
	CONSTRAINT "stock_transfers_from_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "from_warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_transfers_to_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "to_warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_transfers_dispatched_by_fk" FOREIGN KEY ("tenant_id", "dispatched_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_transfers_received_by_fk" FOREIGN KEY ("tenant_id", "received_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_transfers_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_transfers_status_check" CHECK ("status" in ('draft', 'dispatched', 'received', 'cancelled')),
	CONSTRAINT "stock_transfers_number_status_check" CHECK ("status" in ('draft', 'cancelled') OR "number" IS NOT NULL),
	CONSTRAINT "stock_transfers_dispatched_check" CHECK (("status" in ('dispatched', 'received')) = ("dispatched_at" IS NOT NULL) AND ("dispatched_at" IS NULL) = ("dispatched_on" IS NULL) AND ("dispatched_at" IS NULL) = ("dispatched_by" IS NULL)),
	CONSTRAINT "stock_transfers_received_check" CHECK (("status" = 'received') = ("received_at" IS NOT NULL) AND ("received_at" IS NULL) = ("received_on" IS NULL) AND ("received_at" IS NULL) = ("received_by" IS NULL)),
	CONSTRAINT "stock_transfers_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)),
	CONSTRAINT "stock_transfers_dates_check" CHECK ("received_on" IS NULL OR "received_on" >= "dispatched_on"),
	CONSTRAINT "stock_transfers_number_tuple_check" CHECK (("number" IS NULL) = ("number_seq" IS NULL) AND ("number" IS NULL) = ("fiscal_year" IS NULL)),
	CONSTRAINT "stock_transfers_number_seq_check" CHECK ("number_seq" IS NULL OR "number_seq" >= 1),
	CONSTRAINT "stock_transfers_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "stock_transfers_tenant_org_status_idx" ON "app"."stock_transfers" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
SELECT audit.attach('app.stock_transfers');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_transfers');
--> statement-breakpoint
CREATE TABLE "app"."stock_transfer_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_transfer_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"from_location_id" uuid NOT NULL,
	"to_location_id" uuid,
	"batch_id" uuid,
	"quantity" numeric(18, 4) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfer_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_transfer_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_transfer_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_transfer_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_transfer_lines_tenant_org_transfer_line_no_unique" UNIQUE("tenant_id", "organization_id", "stock_transfer_id", "line_no"),
	CONSTRAINT "stock_transfer_lines_transfer_fk" FOREIGN KEY ("tenant_id", "organization_id", "stock_transfer_id") REFERENCES "app"."stock_transfers"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_transfer_lines_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_transfer_lines_from_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "from_location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_transfer_lines_to_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "to_location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_transfer_lines_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "item_id", "batch_id") REFERENCES "app"."stock_batches"("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "stock_transfer_lines_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "stock_transfer_lines_location_check" CHECK ("to_location_id" IS NULL OR "to_location_id" <> "from_location_id")
);
--> statement-breakpoint
SELECT audit.attach('app.stock_transfer_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_transfer_lines');
--> statement-breakpoint
CREATE TABLE "app"."stock_transfer_serials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_transfer_line_id" uuid NOT NULL,
	"serial_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfer_serials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_transfer_serials_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_transfer_serials_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_transfer_serials_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_transfer_serials_tenant_line_serial_unique" UNIQUE("tenant_id", "stock_transfer_line_id", "serial_id"),
	CONSTRAINT "stock_transfer_serials_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "stock_transfer_line_id") REFERENCES "app"."stock_transfer_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_transfer_serials_serial_fk" FOREIGN KEY ("tenant_id", "organization_id", "serial_id") REFERENCES "app"."stock_serials"("tenant_id", "organization_id", "id")
);
--> statement-breakpoint
SELECT audit.attach('app.stock_transfer_serials');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_transfer_serials');
