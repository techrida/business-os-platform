-- 0725_rfq_attachments: files shared with the vendors invited to an RFQ (unit S03). The file is a kernel document of
-- owner type `rfq` (uploaded on the RFQ) or `purchase_request` (a request file marked "Share with vendors", copied
-- when the RFQ opens). An invited vendor lists and downloads only clean files of an open RFQ.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."rfq_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"rfq_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rfq_attachments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "rfq_attachments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "rfq_attachments_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "rfq_attachments_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "rfq_attachments_tenant_rfq_document_unique" UNIQUE("tenant_id", "rfq_id", "document_id"),
	CONSTRAINT "rfq_attachments_rfq_fk" FOREIGN KEY ("tenant_id", "organization_id", "rfq_id") REFERENCES "app"."rfqs"("tenant_id", "organization_id", "id"),
	CONSTRAINT "rfq_attachments_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "rfq_attachments_added_by_fk" FOREIGN KEY ("tenant_id", "added_by") REFERENCES "app"."users"("tenant_id", "id")
);
--> statement-breakpoint
SELECT audit.attach('app.rfq_attachments');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.rfq_attachments');
