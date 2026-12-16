-- 0775_stock_adjustments: stock adjustments with approval (unit S32). A header, its lines and the serial numbers a
-- line names. Stock moves only when the approval is decided (StockAdjustmentSubject.onDecided).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."stock_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"reason_code" text NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"source_id" uuid,
	"warehouse_id" uuid NOT NULL,
	"note" text,
	"requested_by" uuid NOT NULL,
	"approval_request_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"total_value_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"occurred_on" date,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"discarded_at" timestamp with time zone,
	"number" text,
	"number_seq" integer,
	"fiscal_year" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_adjustments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_adjustments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_adjustments_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_adjustments_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_adjustments_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "stock_adjustments_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "number_seq"),
	CONSTRAINT "stock_adjustments_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_adjustments_requested_by_fk" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_adjustments_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_adjustments_reason_code_check" CHECK ("reason_code" in ('damage', 'loss', 'found', 'count_variance', 'opening_balance', 'scrap', 'correction', 'landed_cost')),
	CONSTRAINT "stock_adjustments_source_check" CHECK ("source" in ('manual', 'count', 'return', 'import', 'activation')),
	CONSTRAINT "stock_adjustments_source_id_check" CHECK (("source" in ('manual', 'activation')) = ("source_id" IS NULL)),
	CONSTRAINT "stock_adjustments_status_check" CHECK ("status" in ('draft', 'pending_approval', 'approved', 'rejected', 'discarded')),
	CONSTRAINT "stock_adjustments_number_status_check" CHECK ("status" in ('draft', 'discarded') OR "number" IS NOT NULL),
	CONSTRAINT "stock_adjustments_approval_check" CHECK ("status" in ('draft', 'discarded') OR "approval_request_id" IS NOT NULL),
	CONSTRAINT "stock_adjustments_decided_check" CHECK (("status" in ('approved', 'rejected')) = ("decided_at" IS NOT NULL)),
	CONSTRAINT "stock_adjustments_total_value_check" CHECK ("total_value_npr" >= 0),
	CONSTRAINT "stock_adjustments_number_tuple_check" CHECK ((("number" IS NULL) = ("number_seq" IS NULL)) AND (("number" IS NULL) = ("fiscal_year" IS NULL))),
	CONSTRAINT "stock_adjustments_number_seq_check" CHECK ("number_seq" IS NULL OR "number_seq" >= 1),
	CONSTRAINT "stock_adjustments_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "stock_adjustments_tenant_org_status_idx" ON "app"."stock_adjustments" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
CREATE INDEX "stock_adjustments_tenant_org_source_idx" ON "app"."stock_adjustments" USING btree ("tenant_id","organization_id","source","source_id");
--> statement-breakpoint
SELECT audit.attach('app.stock_adjustments');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_adjustments');
--> statement-breakpoint
CREATE TABLE "app"."stock_adjustment_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_adjustment_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"location_id" uuid,
	"batch_id" uuid,
	"quantity_delta" numeric(18, 4) NOT NULL,
	"unit_value_npr" numeric(18, 2),
	"value_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"opening_case" text,
	"expense_account_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_adjustment_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_adjustment_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_adjustment_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_adjustment_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_adjustment_lines_tenant_org_adjustment_line_no_unique" UNIQUE("tenant_id", "organization_id", "stock_adjustment_id", "line_no"),
	CONSTRAINT "stock_adjustment_lines_adjustment_fk" FOREIGN KEY ("tenant_id", "organization_id", "stock_adjustment_id") REFERENCES "app"."stock_adjustments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_adjustment_lines_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_adjustment_lines_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_adjustment_lines_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "item_id", "batch_id") REFERENCES "app"."stock_batches"("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "stock_adjustment_lines_expense_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "expense_account_id") REFERENCES "app"."expense_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_adjustment_lines_place_check" CHECK ("quantity_delta" = 0 OR "location_id" IS NOT NULL),
	CONSTRAINT "stock_adjustment_lines_unit_value_check" CHECK (("quantity_delta" <= 0 OR "unit_value_npr" IS NOT NULL) AND ("unit_value_npr" IS NULL OR "unit_value_npr" >= 0)),
	CONSTRAINT "stock_adjustment_lines_opening_case_check" CHECK ("opening_case" IS NULL OR "opening_case" in ('billed_expensed', 'billed_before_books', 'unbilled', 'unbilled_used')),
	CONSTRAINT "stock_adjustment_lines_expense_account_check" CHECK ((("opening_case" in ('billed_expensed', 'unbilled_used')) IS NOT DISTINCT FROM ("expense_account_id" IS NOT NULL)) OR ("opening_case" IS NULL AND "expense_account_id" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "stock_adjustment_lines_tenant_org_item_idx" ON "app"."stock_adjustment_lines" USING btree ("tenant_id","organization_id","item_id");
--> statement-breakpoint
SELECT audit.attach('app.stock_adjustment_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_adjustment_lines');
--> statement-breakpoint
CREATE TABLE "app"."stock_adjustment_serials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"stock_adjustment_line_id" uuid NOT NULL,
	"serial_no" text NOT NULL,
	"serial_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_adjustment_serials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_adjustment_serials_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_adjustment_serials_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_adjustment_serials_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_adjustment_serials_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "stock_adjustment_line_id") REFERENCES "app"."stock_adjustment_lines"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_adjustment_serials_serial_fk" FOREIGN KEY ("tenant_id", "organization_id", "serial_id") REFERENCES "app"."stock_serials"("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_adjustment_serials_serial_no_check" CHECK ("serial_no" = btrim("serial_no") AND length("serial_no") BETWEEN 1 AND 100)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "stock_adjustment_serials_tenant_line_serial_unique" ON "app"."stock_adjustment_serials" USING btree ("tenant_id","stock_adjustment_line_id",lower("serial_no"));
--> statement-breakpoint
SELECT audit.attach('app.stock_adjustment_serials');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_adjustment_serials');
