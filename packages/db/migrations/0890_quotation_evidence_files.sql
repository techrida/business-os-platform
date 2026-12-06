-- 0890_quotation_evidence_files: the evidence files a customer uploads in the portal for a quotation version (unit
-- C28, US-219), one row per file, with the kind the customer chose, the document's own number and date.
-- quotation_acceptances (0016, 0018) keeps only a list of kinds and a list of file ids, so it cannot say which file
-- is which; it is append-only, and a file sent after the acceptance has nowhere else to go. Staff still confirm the
-- evidence (quotation_evidence_confirmations, 0107); the sales order's confirm files each document under the kind
-- stored here.
--   * one row per (version, document); never changed or removed (0016's shared append-only function);
--   * the document is an `evidence` file of the version (owner_id = version_id); the API checks that before insert.
-- Entity-owned (tenant_id + organization_id), composite keys, audited, tenant row rule from day one. Starts empty.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."quotation_evidence_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reference" text,
	"evidence_date" date,
	"uploaded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotation_evidence_files_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "quotation_evidence_files_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "quotation_evidence_files_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "quotation_evidence_files_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "quotation_evidence_files_tenant_version_document_unique" UNIQUE("tenant_id", "version_id", "document_id"),
	CONSTRAINT "quotation_evidence_files_version_fk" FOREIGN KEY ("tenant_id", "organization_id", "version_id") REFERENCES "app"."quotation_versions"("tenant_id", "organization_id", "id"),
	CONSTRAINT "quotation_evidence_files_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "quotation_evidence_files_uploaded_by_user_fk" FOREIGN KEY ("tenant_id", "uploaded_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "quotation_evidence_files_kind_check" CHECK ("kind" IN ('contract', 'purchase_order', 'signed_quote')),
	CONSTRAINT "quotation_evidence_files_reference_check" CHECK ("reference" IS NULL OR (btrim("reference") <> '' AND char_length("reference") <= 80))
);
--> statement-breakpoint
CREATE INDEX "quotation_evidence_files_tenant_org_version_idx" ON "app"."quotation_evidence_files" USING btree ("tenant_id", "organization_id", "version_id");
--> statement-breakpoint
-- Frozen once written, like the acceptance and the confirmation (0016's shared function).
CREATE TRIGGER "quotation_evidence_files_append_only" BEFORE UPDATE OR DELETE ON "app"."quotation_evidence_files"
FOR EACH ROW EXECUTE FUNCTION "app"."quotation_append_only"();
--> statement-breakpoint
SELECT audit.attach('app.quotation_evidence_files');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.quotation_evidence_files');
