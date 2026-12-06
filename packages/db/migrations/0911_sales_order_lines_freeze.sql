-- 0911_sales_order_lines_freeze (P7 unit C27): a sales order's lines are frozen once the order leaves draft. Dispatch
-- (Supply) and invoices read them. The one way to add a line to a confirmed order is the change-request amendment
-- (apps/api/src/modules/sales-orders/cr-amendment.ts, increase), which turns the transaction setting
-- bos.order_amendment on just for its insert. A line whose order is not found is left to the foreign key.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE FUNCTION "app"."sales_order_lines_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_status text;
BEGIN
	IF coalesce(current_setting('bos.order_amendment', true), '') = 'on' THEN
		IF TG_OP = 'DELETE' THEN
			RETURN OLD;
		END IF;
		RETURN NEW;
	END IF;
	IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'updated_at') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
		RETURN NEW;
	END IF;
	IF TG_OP IN ('UPDATE', 'DELETE') THEN
		SELECT so."status" INTO v_status FROM "app"."sales_orders" so
		 WHERE so."tenant_id" = OLD."tenant_id" AND so."organization_id" = OLD."organization_id"
		   AND so."id" = OLD."sales_order_id" FOR SHARE;
		IF FOUND AND v_status <> 'draft' THEN
			RAISE EXCEPTION 'sales order %: its lines are frozen once it leaves draft (it is %)', OLD."sales_order_id", v_status
				USING ERRCODE = 'check_violation', CONSTRAINT = 'sales_order_lines_frozen_check';
		END IF;
	END IF;
	IF TG_OP IN ('INSERT', 'UPDATE') THEN
		SELECT so."status" INTO v_status FROM "app"."sales_orders" so
		 WHERE so."tenant_id" = NEW."tenant_id" AND so."organization_id" = NEW."organization_id"
		   AND so."id" = NEW."sales_order_id" FOR SHARE;
		IF FOUND AND v_status <> 'draft' THEN
			RAISE EXCEPTION 'sales order %: its lines are frozen once it leaves draft (it is %)', NEW."sales_order_id", v_status
				USING ERRCODE = 'check_violation', CONSTRAINT = 'sales_order_lines_frozen_check';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."sales_order_lines_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "sales_order_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."sales_order_lines"
FOR EACH ROW EXECUTE FUNCTION "app"."sales_order_lines_guard"();
