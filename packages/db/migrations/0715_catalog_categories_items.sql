-- 0715_catalog_categories_items: the tenant's item categories and items (unit S20). Tenant-wide: no organization.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."catalog_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"parent_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "catalog_categories_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "catalog_categories_parent_fk" FOREIGN KEY ("tenant_id", "parent_id") REFERENCES "app"."catalog_categories"("tenant_id", "id"),
	CONSTRAINT "catalog_categories_code_check" CHECK (length(btrim("code")) BETWEEN 1 AND 40),
	CONSTRAINT "catalog_categories_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 200),
	CONSTRAINT "catalog_categories_parent_self_check" CHECK ("parent_id" IS NULL OR "parent_id" <> "id"),
	CONSTRAINT "catalog_categories_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "catalog_categories_retired_check" CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "catalog_categories_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_categories_tenant_code_unique" ON "app"."catalog_categories" USING btree ("tenant_id",lower("code"));
--> statement-breakpoint
CREATE TABLE "app"."catalog_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"item_type" text NOT NULL,
	"tracking" text DEFAULT 'none' NOT NULL,
	"unit_id" uuid NOT NULL,
	"hs_code" text,
	"category_id" uuid,
	"default_tax_code_id" uuid,
	"brand" text,
	"model" text,
	"warranty_months" integer,
	"is_sold" boolean DEFAULT true NOT NULL,
	"is_purchased" boolean DEFAULT true NOT NULL,
	"standard_cost" numeric(18, 2),
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "catalog_items_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "catalog_items_unit_fk" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "app"."sales_units"("tenant_id", "id"),
	CONSTRAINT "catalog_items_category_fk" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "app"."catalog_categories"("tenant_id", "id"),
	CONSTRAINT "catalog_items_default_tax_code_fk" FOREIGN KEY ("tenant_id", "default_tax_code_id") REFERENCES "app"."tax_codes"("tenant_id", "id"),
	CONSTRAINT "catalog_items_code_check" CHECK (length(btrim("code")) BETWEEN 1 AND 40),
	CONSTRAINT "catalog_items_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 200),
	CONSTRAINT "catalog_items_item_type_check" CHECK ("item_type" in ('stock', 'non_stock', 'service')),
	CONSTRAINT "catalog_items_tracking_check" CHECK ("tracking" in ('none', 'serial', 'batch')),
	CONSTRAINT "catalog_items_tracking_stock_check" CHECK ("tracking" = 'none' OR "item_type" = 'stock'),
	CONSTRAINT "catalog_items_hs_code_check" CHECK ("hs_code" IS NULL OR "hs_code" ~ '^[0-9]{4,10}$'),
	CONSTRAINT "catalog_items_hs_kind_check" CHECK ("hs_code" IS NULL OR "item_type" <> 'service'),
	CONSTRAINT "catalog_items_category_check" CHECK ("item_type" <> 'stock' OR "category_id" IS NOT NULL),
	CONSTRAINT "catalog_items_standard_cost_check" CHECK ("standard_cost" IS NULL OR ("item_type" in ('non_stock', 'service') AND "standard_cost" >= 0)),
	CONSTRAINT "catalog_items_warranty_months_check" CHECK ("warranty_months" IS NULL OR "warranty_months" BETWEEN 0 AND 240),
	CONSTRAINT "catalog_items_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "catalog_items_retired_check" CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "catalog_items_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_items_tenant_code_unique" ON "app"."catalog_items" USING btree ("tenant_id",lower("code"));
--> statement-breakpoint
CREATE INDEX "catalog_items_tenant_category_idx" ON "app"."catalog_items" USING btree ("tenant_id","category_id");
--> statement-breakpoint
CREATE INDEX "catalog_items_tenant_status_idx" ON "app"."catalog_items" USING btree ("tenant_id","status");
--> statement-breakpoint
CREATE INDEX "catalog_items_tenant_name_idx" ON "app"."catalog_items" USING btree ("tenant_id",lower("name"));
--> statement-breakpoint
SELECT audit.attach('app.catalog_categories');
--> statement-breakpoint
SELECT audit.attach('app.catalog_items');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.catalog_categories');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.catalog_items');
