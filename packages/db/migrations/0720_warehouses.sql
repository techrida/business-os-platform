-- 0720_warehouses: the entity's warehouses and the storage, quarantine and transit locations inside them; every
-- legal entity that exists now gets a warehouse MAIN "Main" with its three locations (unit S21).
-- set_config(..., true) lasts to the end of the migrator's transaction, so the inserted rows are written to the
-- trail as system:migration-0720. bos.organization_id is set per entity in the loop.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0720', true),
	set_config('bos.correlation_id', 'migration-0720:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
CREATE TABLE "app"."warehouses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"address" jsonb,
	"status" text DEFAULT 'active' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"retired_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "warehouses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "warehouses_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "warehouses_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "warehouses_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "warehouses_code_check" CHECK (length(btrim("code")) BETWEEN 1 AND 20),
	CONSTRAINT "warehouses_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
	CONSTRAINT "warehouses_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "warehouses_retired_check" CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "warehouses_default_active_check" CHECK ("is_default" = false OR "status" = 'active'),
	CONSTRAINT "warehouses_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "warehouses_tenant_org_code_unique" ON "app"."warehouses" USING btree ("tenant_id","organization_id",lower("code"));
--> statement-breakpoint
CREATE UNIQUE INDEX "warehouses_tenant_org_default_unique" ON "app"."warehouses" USING btree ("tenant_id","organization_id") WHERE "is_default";
--> statement-breakpoint
CREATE TABLE "app"."warehouse_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'storage' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "warehouse_locations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "warehouse_locations_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "warehouse_locations_warehouse_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id") REFERENCES "app"."warehouses"("tenant_id", "organization_id", "id"),
	CONSTRAINT "warehouse_locations_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "warehouse_locations_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "warehouse_locations_tenant_org_warehouse_id_unique" UNIQUE("tenant_id", "organization_id", "warehouse_id", "id"),
	CONSTRAINT "warehouse_locations_code_check" CHECK (length(btrim("code")) BETWEEN 1 AND 20),
	CONSTRAINT "warehouse_locations_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
	CONSTRAINT "warehouse_locations_kind_check" CHECK ("kind" in ('storage', 'quarantine', 'transit')),
	CONSTRAINT "warehouse_locations_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "warehouse_locations_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "warehouse_locations_tenant_org_warehouse_code_unique" ON "app"."warehouse_locations" USING btree ("tenant_id","organization_id","warehouse_id",lower("code"));
--> statement-breakpoint
CREATE UNIQUE INDEX "warehouse_locations_tenant_org_warehouse_special_unique" ON "app"."warehouse_locations" USING btree ("tenant_id","organization_id","warehouse_id","kind") WHERE "kind" in ('quarantine', 'transit') AND "status" = 'active';
--> statement-breakpoint
SELECT audit.attach('app.warehouses');
--> statement-breakpoint
SELECT audit.attach('app.warehouse_locations');
--> statement-breakpoint
DO $$
DECLARE
	entity record;
	main_id uuid;
BEGIN
	FOR entity IN
		SELECT org.tenant_id, org.id AS organization_id
		FROM app.organizations org
		ORDER BY org.tenant_id, org.id
	LOOP
		PERFORM set_config('bos.organization_id', entity.organization_id::text, true);

		INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
		VALUES (entity.tenant_id, entity.organization_id, 'MAIN', 'Main', true)
		RETURNING id INTO main_id;

		INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
		VALUES
			(entity.tenant_id, entity.organization_id, main_id, 'MAIN', 'Main', 'storage'),
			(entity.tenant_id, entity.organization_id, main_id, 'QUARANTINE', 'Quarantine', 'quarantine'),
			(entity.tenant_id, entity.organization_id, main_id, 'TRANSIT', 'In transit', 'transit');
	END LOOP;
END
$$;
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.warehouses');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.warehouse_locations');
