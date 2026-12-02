ALTER TABLE app.quotations ADD COLUMN supply_type text CHECK (supply_type IN ('goods','service','mixed'));
--> statement-breakpoint
ALTER TABLE app.sales_orders ADD COLUMN supply_type text CHECK (supply_type IN ('goods','service','mixed'));
--> statement-breakpoint
ALTER TABLE app.invoices ADD COLUMN supply_type text CHECK (supply_type IN ('goods','service','mixed'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "app"."quotations_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF OLD."id" IS DISTINCT FROM NEW."id"
		OR OLD."tenant_id" IS DISTINCT FROM NEW."tenant_id"
		OR OLD."organization_id" IS DISTINCT FROM NEW."organization_id"
		OR OLD."number" IS DISTINCT FROM NEW."number"
		OR OLD."opportunity_id" IS DISTINCT FROM NEW."opportunity_id"
		OR (OLD."customer_party_id" IS NOT NULL AND OLD."customer_party_id" IS DISTINCT FROM NEW."customer_party_id") THEN
		RAISE EXCEPTION 'quotation %: number, opportunity, entity and customer cannot change', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'quotations_identity_check';
	END IF;
	IF OLD.supply_type IS NOT NULL AND OLD.supply_type IS DISTINCT FROM NEW.supply_type THEN
     RAISE EXCEPTION 'Quotation supply type cannot change' USING ERRCODE='check_violation';
 END IF;
 IF OLD.supply_type IS NULL AND NEW.supply_type IS NOT NULL AND (
   EXISTS (SELECT 1 FROM app.quotation_versions WHERE quotation_id=OLD.id AND status NOT IN ('draft','returned'))
   OR EXISTS (SELECT 1 FROM app.sales_orders WHERE quotation_id=OLD.id)
 ) THEN
   RAISE EXCEPTION 'supply_type_mismatch: quotation has frozen history'
     USING ERRCODE='check_violation', CONSTRAINT='quotation_frozen_supply_type';
 END IF;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.quotations_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION app.supply_type_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE expected text;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF NEW.supply_type IS DISTINCT FROM OLD.supply_type THEN
     RAISE EXCEPTION 'Document supply type mismatch' USING ERRCODE='check_violation', CONSTRAINT='supply_type_match';
   END IF;
   IF TG_TABLE_NAME='sales_orders' THEN
     IF OLD.quotation_id IS NOT DISTINCT FROM NEW.quotation_id THEN RETURN NEW; END IF;
   ELSIF OLD.sales_order_id IS NOT DISTINCT FROM NEW.sales_order_id
     AND OLD.original_invoice_id IS NOT DISTINCT FROM NEW.original_invoice_id THEN
     RETURN NEW;
   END IF;
 END IF;
 IF TG_TABLE_NAME='sales_orders' THEN
   SELECT supply_type INTO expected FROM app.quotations WHERE tenant_id=NEW.tenant_id AND id=NEW.quotation_id FOR SHARE;
 ELSIF NEW.original_invoice_id IS NOT NULL THEN
   SELECT supply_type INTO expected FROM app.invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.original_invoice_id;
 ELSIF NEW.sales_order_id IS NOT NULL THEN
   SELECT supply_type INTO expected FROM app.sales_orders WHERE tenant_id=NEW.tenant_id AND id=NEW.sales_order_id;
 ELSE
   RETURN NEW;
 END IF;
 IF NEW.supply_type IS DISTINCT FROM expected THEN
   RAISE EXCEPTION 'Document supply type mismatch' USING ERRCODE='check_violation', CONSTRAINT='supply_type_match';
 END IF;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.supply_type_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER supply_type_guard BEFORE INSERT OR UPDATE ON app.sales_orders FOR EACH ROW EXECUTE FUNCTION app.supply_type_guard();
--> statement-breakpoint
CREATE TRIGGER supply_type_guard BEFORE INSERT OR UPDATE ON app.invoices FOR EACH ROW EXECUTE FUNCTION app.supply_type_guard();
