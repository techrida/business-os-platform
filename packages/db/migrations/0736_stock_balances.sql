-- 0736_stock_balances: stored stock balances, cost pools and reservations, written only by SECURITY DEFINER
-- triggers on stock_movements and stock_reservations (unit S22). Also the guard that freezes an item's type,
-- tracking and unit once it has a movement.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."stock_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"batch_id" uuid,
	"quantity" numeric(18, 4) DEFAULT 0 NOT NULL,
	"reserved" numeric(18, 4) DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_balances_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_balances_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_balances_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_balances_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_balances_tenant_org_item_location_batch_unique" UNIQUE NULLS NOT DISTINCT("tenant_id", "organization_id", "item_id", "location_id", "batch_id"),
	CONSTRAINT "stock_balances_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_balances_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id", "location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "warehouse_id", "id"),
	CONSTRAINT "stock_balances_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "item_id", "batch_id") REFERENCES "app"."stock_batches"("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "stock_balances_quantity_check" CHECK ("quantity" >= 0),
	CONSTRAINT "stock_balances_reserved_check" CHECK ("reserved" >= 0 AND "reserved" <= "quantity")
);
--> statement-breakpoint
CREATE INDEX "stock_balances_tenant_org_warehouse_item_idx" ON "app"."stock_balances" USING btree ("tenant_id","organization_id","warehouse_id","item_id");
--> statement-breakpoint
SELECT audit.attach('app.stock_balances');
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "app"."stock_balances" FROM "bos_app";
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_balances');
--> statement-breakpoint
CREATE TABLE "app"."stock_item_costs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" numeric(18, 4) DEFAULT 0 NOT NULL,
	"value_npr" numeric(18, 2) DEFAULT 0 NOT NULL,
	"last_movement_seq" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_item_costs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_item_costs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_item_costs_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_item_costs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_item_costs_tenant_org_item_unique" UNIQUE("tenant_id", "organization_id", "item_id"),
	CONSTRAINT "stock_item_costs_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_item_costs_quantity_check" CHECK ("quantity" >= 0),
	CONSTRAINT "stock_item_costs_value_check" CHECK ("value_npr" >= 0),
	CONSTRAINT "stock_item_costs_empty_check" CHECK ("quantity" <> 0 OR "value_npr" = 0)
);
--> statement-breakpoint
SELECT audit.attach('app.stock_item_costs');
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "app"."stock_item_costs" FROM "bos_app";
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_item_costs');
--> statement-breakpoint
CREATE TABLE "app"."stock_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"source_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"batch_id" uuid,
	"quantity" numeric(18, 4) NOT NULL,
	"reserved_by" uuid NOT NULL,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_reservations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "stock_reservations_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "stock_reservations_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "stock_reservations_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "stock_reservations_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "app"."catalog_items"("tenant_id", "id"),
	CONSTRAINT "stock_reservations_location_fk" FOREIGN KEY ("tenant_id", "organization_id", "warehouse_id", "location_id") REFERENCES "app"."warehouse_locations"("tenant_id", "organization_id", "warehouse_id", "id"),
	CONSTRAINT "stock_reservations_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "item_id", "batch_id") REFERENCES "app"."stock_batches"("tenant_id", "organization_id", "item_id", "id"),
	CONSTRAINT "stock_reservations_reserved_by_fk" FOREIGN KEY ("tenant_id", "reserved_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "stock_reservations_source_type_check" CHECK ("source_type" in ('delivery_order')),
	CONSTRAINT "stock_reservations_quantity_check" CHECK ("quantity" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "stock_reservations_tenant_org_source_line_open_unique" ON "app"."stock_reservations" USING btree ("tenant_id","organization_id","source_type","source_line_id") WHERE "released_at" IS NULL;
--> statement-breakpoint
SELECT audit.attach('app.stock_reservations');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.stock_reservations');
--> statement-breakpoint
-- SECURITY DEFINER: bos_app holds no write right on stock_balances or stock_item_costs; only this trigger writes them.
CREATE FUNCTION "app"."stock_movements_apply"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	-- Postgres checks a row's CHECK constraints before ON CONFLICT, so a negative quantity must update the
	-- existing row; only a first row is inserted, and a negative first row fails the check (no stock there).
	IF NEW."movement_type" <> 'revaluation' THEN
		UPDATE "app"."stock_balances"
			SET "quantity" = "quantity" + NEW."quantity", "updated_at" = now()
			WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id"
				AND "item_id" = NEW."item_id" AND "location_id" = NEW."location_id"
				AND "batch_id" IS NOT DISTINCT FROM NEW."batch_id";
		IF NOT FOUND THEN
			INSERT INTO "app"."stock_balances" ("tenant_id", "organization_id", "item_id", "warehouse_id", "location_id", "batch_id", "quantity")
			VALUES (NEW."tenant_id", NEW."organization_id", NEW."item_id", NEW."warehouse_id", NEW."location_id", NEW."batch_id", NEW."quantity")
			ON CONFLICT ON CONSTRAINT "stock_balances_tenant_org_item_location_batch_unique" DO UPDATE
				SET "quantity" = "app"."stock_balances"."quantity" + EXCLUDED."quantity", "updated_at" = now();
		END IF;
	END IF;
	-- A transfer pair moves stock between places of one entity and leaves its pool as it was. Applying the legs one
	-- by one would leave a pool of no units with a value after a full transfer_out (stock_item_costs_empty_check).
	IF NEW."movement_type" IN ('transfer_out', 'transfer_in') THEN
		RETURN NULL;
	END IF;
	UPDATE "app"."stock_item_costs"
		SET "quantity" = "quantity" + NEW."quantity",
			"value_npr" = "value_npr" + NEW."value_npr",
			"last_movement_seq" = NEW."movement_seq",
			"updated_at" = now()
		WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id" AND "item_id" = NEW."item_id";
	IF NOT FOUND THEN
		INSERT INTO "app"."stock_item_costs" ("tenant_id", "organization_id", "item_id", "quantity", "value_npr", "last_movement_seq")
		VALUES (NEW."tenant_id", NEW."organization_id", NEW."item_id", NEW."quantity", NEW."value_npr", NEW."movement_seq")
		ON CONFLICT ON CONSTRAINT "stock_item_costs_tenant_org_item_unique" DO UPDATE
			SET "quantity" = "app"."stock_item_costs"."quantity" + EXCLUDED."quantity",
				"value_npr" = "app"."stock_item_costs"."value_npr" + EXCLUDED."value_npr",
				"last_movement_seq" = EXCLUDED."last_movement_seq",
				"updated_at" = now();
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."stock_movements_apply"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "stock_movements_apply" AFTER INSERT ON "app"."stock_movements"
FOR EACH ROW EXECUTE FUNCTION "app"."stock_movements_apply"();
--> statement-breakpoint
CREATE FUNCTION "app"."stock_reservations_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'stock_reservations: rows are never deleted; release them instead'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_reservations_guard';
	END IF;
	IF OLD."released_at" IS NOT NULL
		OR NEW."released_at" IS NULL
		OR NEW."id" IS DISTINCT FROM OLD."id"
		OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
		OR NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
		OR NEW."source_type" IS DISTINCT FROM OLD."source_type"
		OR NEW."source_id" IS DISTINCT FROM OLD."source_id"
		OR NEW."source_line_id" IS DISTINCT FROM OLD."source_line_id"
		OR NEW."item_id" IS DISTINCT FROM OLD."item_id"
		OR NEW."warehouse_id" IS DISTINCT FROM OLD."warehouse_id"
		OR NEW."location_id" IS DISTINCT FROM OLD."location_id"
		OR NEW."batch_id" IS DISTINCT FROM OLD."batch_id"
		OR NEW."quantity" IS DISTINCT FROM OLD."quantity"
		OR NEW."reserved_by" IS DISTINCT FROM OLD."reserved_by"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
		RAISE EXCEPTION 'stock_reservations: only released_at may change, once, from empty to a time'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_reservations_guard';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."stock_reservations_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "stock_reservations_guard" BEFORE UPDATE OR DELETE ON "app"."stock_reservations"
FOR EACH ROW EXECUTE FUNCTION "app"."stock_reservations_guard"();
--> statement-breakpoint
-- SECURITY DEFINER for the same reason as stock_movements_apply.
CREATE FUNCTION "app"."stock_reservations_apply"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."released_at" IS NOT NULL THEN
			RAISE EXCEPTION 'stock_reservations: a reservation starts open'
				USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_reservations_guard';
		END IF;
		UPDATE "app"."stock_balances" SET "reserved" = "reserved" + NEW."quantity", "updated_at" = now()
			WHERE "tenant_id" = NEW."tenant_id" AND "organization_id" = NEW."organization_id" AND "item_id" = NEW."item_id"
				AND "location_id" = NEW."location_id" AND "batch_id" IS NOT DISTINCT FROM NEW."batch_id";
		IF NOT FOUND THEN
			RAISE EXCEPTION 'stock_reservations: no stock at this place to reserve'
				USING ERRCODE = 'check_violation', CONSTRAINT = 'stock_balances_reserved_check';
		END IF;
	ELSIF TG_OP = 'UPDATE' AND OLD."released_at" IS NULL AND NEW."released_at" IS NOT NULL THEN
		UPDATE "app"."stock_balances" SET "reserved" = "reserved" - OLD."quantity", "updated_at" = now()
			WHERE "tenant_id" = OLD."tenant_id" AND "organization_id" = OLD."organization_id" AND "item_id" = OLD."item_id"
				AND "location_id" = OLD."location_id" AND "batch_id" IS NOT DISTINCT FROM OLD."batch_id";
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."stock_reservations_apply"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "stock_reservations_apply" AFTER INSERT OR UPDATE OF "released_at" ON "app"."stock_reservations"
FOR EACH ROW EXECUTE FUNCTION "app"."stock_reservations_apply"();
--> statement-breakpoint
-- Not SECURITY DEFINER: it reads stock_movements, which bos_app may read already.
CREATE FUNCTION "app"."catalog_items_stock_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF (NEW."item_type" IS DISTINCT FROM OLD."item_type"
		OR NEW."tracking" IS DISTINCT FROM OLD."tracking"
		OR NEW."unit_id" IS DISTINCT FROM OLD."unit_id")
		AND EXISTS (SELECT 1 FROM "app"."stock_movements" m WHERE m."tenant_id" = OLD."tenant_id" AND m."item_id" = OLD."id") THEN
		RAISE EXCEPTION 'catalog_items: item_type, tracking and unit_id cannot change once the item has stock movements'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'catalog_items_stock_guard';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."catalog_items_stock_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "catalog_items_stock_guard" BEFORE UPDATE ON "app"."catalog_items"
FOR EACH ROW EXECUTE FUNCTION "app"."catalog_items_stock_guard"();
