-- 0700_purchase_request_attachments: files attached to a purchase request, with the two marks a requester sets
-- (share with vendors, emergency evidence) (unit S01). The file itself is a kernel document with owner type
-- `purchase_request` and owner id the request id. Emergency evidence is never shared with vendors.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."purchase_request_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"purchase_request_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"kind" text DEFAULT 'other' NOT NULL,
	"share_with_vendors" boolean DEFAULT false NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_request_attachments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "purchase_request_attachments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "purchase_request_attachments_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "purchase_request_attachments_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "purchase_request_attachments_tenant_pr_document_unique" UNIQUE("tenant_id", "purchase_request_id", "document_id"),
	CONSTRAINT "purchase_request_attachments_purchase_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "purchase_request_id") REFERENCES "app"."purchase_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "purchase_request_attachments_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "purchase_request_attachments_added_by_fk" FOREIGN KEY ("tenant_id", "added_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "purchase_request_attachments_kind_check" CHECK ("kind" in ('specification', 'emergency_evidence', 'other')),
	CONSTRAINT "purchase_request_attachments_emergency_share_check" CHECK ("kind" <> 'emergency_evidence' OR "share_with_vendors" = false)
);
--> statement-breakpoint
SELECT audit.attach('app.purchase_request_attachments');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.purchase_request_attachments');
