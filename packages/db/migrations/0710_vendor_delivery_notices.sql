-- 0710_vendor_delivery_notices: a vendor's notice that goods are on the way for one of its purchase orders, with the
-- challan and photos, and optional per-line quantities (unit S08).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."vendor_delivery_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"vendor_party_id" uuid,
	"vendor_party_kind" text GENERATED ALWAYS AS ('vendor') STORED,
	"vendor_reference" text NOT NULL,
	"dispatched_on" date NOT NULL,
	"expected_on" date,
	"note" text,
	"status" text DEFAULT 'submitted' NOT NULL,
	"receipt_id" uuid,
	"submitted_by_user_id" uuid NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_delivery_notices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "vendor_delivery_notices_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "vendor_delivery_notices_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "vendor_delivery_notices_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "vendor_delivery_notices_vendor_party_fk" FOREIGN KEY ("tenant_id", "vendor_party_id", "vendor_party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "vendor_delivery_notices_vendor_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "vendor_party_id") REFERENCES "app"."vendor_accounts"("tenant_id", "organization_id", "vendor_id"),
	CONSTRAINT "vendor_delivery_notices_purchase_order_fk" FOREIGN KEY ("tenant_id", "organization_id", "vendor_party_id", "purchase_order_id") REFERENCES "app"."purchase_orders"("tenant_id", "organization_id", "vendor_id", "id"),
	CONSTRAINT "vendor_delivery_notices_receipt_fk" FOREIGN KEY ("tenant_id", "organization_id", "purchase_order_id", "receipt_id") REFERENCES "app"."receipts"("tenant_id", "organization_id", "purchase_order_id", "id"),
	CONSTRAINT "vendor_delivery_notices_submitted_by_fk" FOREIGN KEY ("tenant_id", "submitted_by_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "vendor_delivery_notices_vendor_check" CHECK ("vendor_party_id" IS NOT NULL),
	CONSTRAINT "vendor_delivery_notices_status_check" CHECK ("status" in ('submitted', 'received', 'withdrawn')),
	CONSTRAINT "vendor_delivery_notices_received_check" CHECK (("status" = 'received') = ("receipt_id" IS NOT NULL)),
	CONSTRAINT "vendor_delivery_notices_withdrawn_check" CHECK (("status" = 'withdrawn') = ("withdrawn_at" IS NOT NULL)),
	CONSTRAINT "vendor_delivery_notices_reference_check" CHECK (btrim("vendor_reference") <> '' AND length("vendor_reference") <= 100),
	CONSTRAINT "vendor_delivery_notices_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "vendor_delivery_notices_tenant_vendor_party_idx" ON "app"."vendor_delivery_notices" USING btree ("tenant_id","vendor_party_id");
--> statement-breakpoint
CREATE INDEX "vendor_delivery_notices_tenant_org_po_idx" ON "app"."vendor_delivery_notices" USING btree ("tenant_id","organization_id","purchase_order_id");
--> statement-breakpoint
CREATE TABLE "app"."vendor_delivery_notice_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"vendor_delivery_notice_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_delivery_notice_documents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "vendor_delivery_notice_documents_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "vendor_delivery_notice_documents_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "vendor_delivery_notice_documents_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "vendor_delivery_notice_documents_tenant_notice_document_unique" UNIQUE("tenant_id", "vendor_delivery_notice_id", "document_id"),
	CONSTRAINT "vendor_delivery_notice_documents_notice_fk" FOREIGN KEY ("tenant_id", "organization_id", "vendor_delivery_notice_id") REFERENCES "app"."vendor_delivery_notices"("tenant_id", "organization_id", "id"),
	CONSTRAINT "vendor_delivery_notice_documents_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id")
);
--> statement-breakpoint
CREATE TABLE "app"."vendor_delivery_notice_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"vendor_delivery_notice_id" uuid NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"po_line_id" uuid NOT NULL,
	"quantity" numeric(18, 4) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_delivery_notice_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "vendor_delivery_notice_lines_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "vendor_delivery_notice_lines_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "vendor_delivery_notice_lines_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "vendor_delivery_notice_lines_tenant_notice_po_line_unique" UNIQUE("tenant_id", "vendor_delivery_notice_id", "po_line_id"),
	CONSTRAINT "vendor_delivery_notice_lines_notice_fk" FOREIGN KEY ("tenant_id", "organization_id", "vendor_delivery_notice_id") REFERENCES "app"."vendor_delivery_notices"("tenant_id", "organization_id", "id"),
	CONSTRAINT "vendor_delivery_notice_lines_po_line_fk" FOREIGN KEY ("tenant_id", "organization_id", "purchase_order_id", "po_line_id") REFERENCES "app"."purchase_order_lines"("tenant_id", "organization_id", "purchase_order_id", "id"),
	CONSTRAINT "vendor_delivery_notice_lines_quantity_check" CHECK ("quantity" > 0)
);
--> statement-breakpoint
SELECT audit.attach('app.vendor_delivery_notices');
--> statement-breakpoint
SELECT audit.attach('app.vendor_delivery_notice_documents');
--> statement-breakpoint
SELECT audit.attach('app.vendor_delivery_notice_lines');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.vendor_delivery_notices');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.vendor_delivery_notice_documents');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.vendor_delivery_notice_lines');
