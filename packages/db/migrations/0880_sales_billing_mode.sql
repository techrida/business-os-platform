-- 0880_sales_billing_mode (P7 unit C22): how a quotation and its sales order are billed. schedule (as today),
-- time_material (from approved hours, capped by the order total) or recurring (C21). Existing rows take 'schedule'.
-- The quotation's mode is frozen once the version leaves draft or returned, by its own trigger (CH-40); a T&M
-- order keeps the schedule sum rule with a 'time' line, so billing_schedule_lines accepts the trigger 'time'.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."sales_orders" ADD COLUMN "billing_mode" text DEFAULT 'schedule' NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."sales_orders" ADD CONSTRAINT "sales_orders_billing_mode_check" CHECK ("billing_mode" in ('schedule', 'time_material', 'recurring'));
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD COLUMN "billing_mode" text DEFAULT 'schedule' NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."quotation_versions" ADD CONSTRAINT "quotation_versions_billing_mode_check" CHECK ("billing_mode" in ('schedule', 'time_material', 'recurring'));
--> statement-breakpoint
CREATE FUNCTION "app"."quotation_versions_billing_mode_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF OLD."status" IN ('draft', 'returned') THEN
		RETURN NEW;
	END IF;
	IF NEW."billing_mode" IS DISTINCT FROM OLD."billing_mode" THEN
		RAISE EXCEPTION 'quotation version %: the billing mode is frozen once the version leaves draft', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'quotation_versions_billing_mode_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."quotation_versions_billing_mode_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "quotation_versions_billing_mode_guard" BEFORE UPDATE ON "app"."quotation_versions"
FOR EACH ROW EXECUTE FUNCTION "app"."quotation_versions_billing_mode_guard"();
--> statement-breakpoint
ALTER TABLE "app"."billing_schedule_lines" DROP CONSTRAINT "billing_schedule_lines_trigger_check";
--> statement-breakpoint
ALTER TABLE "app"."billing_schedule_lines" ADD CONSTRAINT "billing_schedule_lines_trigger_check" CHECK ("trigger" in ('advance', 'milestone', 'uat', 'delivery', 'date', 'manual', 'time'));
