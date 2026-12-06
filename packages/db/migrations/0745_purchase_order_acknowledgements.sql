-- 0745_purchase_order_acknowledgements: the vendor's answer to one purchase order version, acknowledged or cannot
-- fulfil, from the portal or recorded by staff with a proof file (unit S07). No row for a version means awaiting.
-- Rows are never changed or removed.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."purchase_order_acknowledgements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"decision" text NOT NULL,
	"promised_on" date,
	"note" text,
	"acknowledged_by_user_id" uuid,
	"recorded_by_staff_id" uuid,
	"evidence_document_id" uuid,
	"acknowledged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_order_acknowledgements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "purchase_order_acknowledgements_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "purchase_order_acknowledgements_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "purchase_order_acknowledgements_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "purchase_order_acknowledgements_tenant_org_po_version_unique" UNIQUE("tenant_id", "organization_id", "purchase_order_id", "version_no"),
	CONSTRAINT "purchase_order_acknowledgements_version_fk" FOREIGN KEY ("tenant_id", "organization_id", "purchase_order_id", "version_no") REFERENCES "app"."purchase_order_versions"("tenant_id", "organization_id", "purchase_order_id", "version"),
	CONSTRAINT "purchase_order_acknowledgements_user_fk" FOREIGN KEY ("tenant_id", "acknowledged_by_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "purchase_order_acknowledgements_staff_fk" FOREIGN KEY ("tenant_id", "recorded_by_staff_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "purchase_order_acknowledgements_evidence_fk" FOREIGN KEY ("tenant_id", "organization_id", "evidence_document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "purchase_order_acknowledgements_decision_check" CHECK ("decision" in ('acknowledged', 'cannot_fulfil')),
	CONSTRAINT "purchase_order_acknowledgements_actor_check" CHECK (("acknowledged_by_user_id" IS NULL) <> ("recorded_by_staff_id" IS NULL)),
	CONSTRAINT "purchase_order_acknowledgements_staff_evidence_check" CHECK ("recorded_by_staff_id" IS NULL OR "evidence_document_id" IS NOT NULL),
	CONSTRAINT "purchase_order_acknowledgements_note_check" CHECK ("decision" <> 'cannot_fulfil' OR ("note" IS NOT NULL AND btrim("note") <> ''))
);
--> statement-breakpoint
CREATE FUNCTION "app"."purchase_order_acknowledgements_append_only"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	RAISE EXCEPTION '%: rows are append-only (% refused)', TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."purchase_order_acknowledgements_append_only"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "purchase_order_acknowledgements_append_only" BEFORE UPDATE OR DELETE ON "app"."purchase_order_acknowledgements"
FOR EACH ROW EXECUTE FUNCTION "app"."purchase_order_acknowledgements_append_only"();
--> statement-breakpoint
SELECT audit.attach('app.purchase_order_acknowledgements');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.purchase_order_acknowledgements');
