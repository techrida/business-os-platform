-- 0726_vendor_quotation_revisions: a revised quotation is a new row (unit S03). revision_no counts a vendor's
-- quotations on one RFQ; superseded_by_id points from an old revision to the one that replaced it. The old unique
-- key (one row per RFQ and vendor) becomes "one live row per RFQ and vendor" (superseded_by_id IS NULL).
-- No foreign key uses the dropped key: they use the (rfq, id), (vendor, id) and (request, id) keys (0033, 0034).
-- Existing rows become revision 1 and live; no row is updated, so no audit row is written.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."vendor_quotations" ADD COLUMN "revision_no" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."vendor_quotations" ADD COLUMN "superseded_by_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."vendor_quotations" ADD CONSTRAINT "vendor_quotations_revision_no_check" CHECK ("revision_no" >= 1);
--> statement-breakpoint
ALTER TABLE "app"."vendor_quotations" ADD CONSTRAINT "vendor_quotations_tenant_org_rfq_vendor_revision_unique" UNIQUE("tenant_id", "organization_id", "rfq_id", "vendor_id", "revision_no");
--> statement-breakpoint
ALTER TABLE "app"."vendor_quotations" ADD CONSTRAINT "vendor_quotations_superseded_by_fk" FOREIGN KEY ("tenant_id", "organization_id", "rfq_id", "superseded_by_id") REFERENCES "app"."vendor_quotations"("tenant_id", "organization_id", "rfq_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."vendor_quotations" DROP CONSTRAINT "vendor_quotations_tenant_org_rfq_vendor_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_quotations_tenant_org_rfq_vendor_live_unique" ON "app"."vendor_quotations" USING btree ("tenant_id", "organization_id", "rfq_id", "vendor_id") WHERE "superseded_by_id" IS NULL;
