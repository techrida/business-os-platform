-- 0410_employee_documents (P7 unit H07): employee document types and employee documents. The file bytes live in the
-- documents kernel under owner type 'employee_document', owner id = employee_documents.id. Six default types are
-- written for every existing entity (is_default = true until someone saves the row). Names mirrored in
-- src/schema/people-documents.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."employee_document_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"default_visibility" text DEFAULT 'hr_only' NOT NULL,
	"tracks_expiry" boolean DEFAULT false NOT NULL,
	"retention_class" text DEFAULT 'employment_file' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_document_types_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "employee_document_types_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_document_types_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "employee_document_types_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "employee_document_types_default_visibility_check" CHECK ("default_visibility" in ('shared_with_employee', 'hr_only')),
	CONSTRAINT "employee_document_types_retention_class_check" CHECK ("retention_class" in ('employment_file', 'medical', 'identity')),
	CONSTRAINT "employee_document_types_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "employee_document_types_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
	CONSTRAINT "employee_document_types_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "employee_document_types_tenant_org_active_name_unique" ON "app"."employee_document_types" USING btree ("tenant_id", "organization_id", lower(btrim("name"))) WHERE "status" = 'active';
--> statement-breakpoint
CREATE TABLE "app"."employee_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"doc_type_id" uuid NOT NULL,
	"visibility" text NOT NULL,
	"issued_on" date,
	"expires_on" date,
	"status" text DEFAULT 'active' NOT NULL,
	"added_by" uuid NOT NULL,
	"removed_at" timestamp with time zone,
	"expiry_notified_at" timestamp with time zone,
	"bytes_purged_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_documents_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "employee_documents_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_documents_tenant_org_document_unique" UNIQUE("tenant_id", "organization_id", "document_id"),
	CONSTRAINT "employee_documents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "employee_documents_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "employee_documents_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_documents_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_documents_doc_type_fk" FOREIGN KEY ("tenant_id", "organization_id", "doc_type_id") REFERENCES "app"."employee_document_types"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_documents_added_by_user_fk" FOREIGN KEY ("tenant_id", "added_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "employee_documents_visibility_check" CHECK ("visibility" in ('shared_with_employee', 'hr_only')),
	CONSTRAINT "employee_documents_status_check" CHECK ("status" in ('active', 'superseded', 'removed')),
	CONSTRAINT "employee_documents_removed_at_check" CHECK (("status" = 'removed') = ("removed_at" IS NOT NULL)),
	CONSTRAINT "employee_documents_dates_check" CHECK ("expires_on" IS NULL OR "issued_on" IS NULL OR "expires_on" >= "issued_on"),
	CONSTRAINT "employee_documents_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "employee_documents_tenant_org_employee_idx" ON "app"."employee_documents" USING btree ("tenant_id", "organization_id", "employee_id", "status");
--> statement-breakpoint
CREATE INDEX "employee_documents_tenant_org_expires_idx" ON "app"."employee_documents" USING btree ("tenant_id", "organization_id", "expires_on") WHERE "status" = 'active' AND "expires_on" IS NOT NULL;
--> statement-breakpoint
SELECT audit.attach('app.employee_document_types');
--> statement-breakpoint
SELECT audit.attach('app.employee_documents');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.employee_document_types');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.employee_documents');
--> statement-breakpoint
SELECT
	set_config('bos.actor_kind', 'system', true),
	set_config('bos.actor_id', 'system:migration-0410', true),
	set_config('bos.correlation_id', 'migration-0410:' || gen_random_uuid()::text, true),
	set_config('bos.ip', '', true),
	set_config('bos.user_agent', '', true);
--> statement-breakpoint
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN SELECT org.tenant_id, org.id AS organization_id FROM app.organizations org ORDER BY org.tenant_id, org.id LOOP
    PERFORM set_config('bos.tenant_id', target.tenant_id::text, true);
    PERFORM set_config('bos.organization_id', target.organization_id::text, true);
    IF NOT EXISTS (SELECT 1 FROM app.employee_document_types t WHERE t.tenant_id = target.tenant_id AND t.organization_id = target.organization_id) THEN
      INSERT INTO app.employee_document_types (tenant_id, organization_id, name, default_visibility, tracks_expiry, retention_class, is_default)
      SELECT target.tenant_id, target.organization_id, v.name, v.default_visibility, v.tracks_expiry, v.retention_class, true
        FROM (VALUES
          ('Appointment letter', 'shared_with_employee', false, 'employment_file'),
          ('Contract', 'shared_with_employee', true, 'employment_file'),
          ('Identity copy', 'shared_with_employee', true, 'identity'),
          ('Academic certificate', 'shared_with_employee', false, 'employment_file'),
          ('Medical certificate', 'hr_only', false, 'medical'),
          ('Disciplinary note', 'hr_only', false, 'employment_file')
        ) AS v(name, default_visibility, tracks_expiry, retention_class);
    END IF;
  END LOOP;
  PERFORM set_config('bos.tenant_id', '', true);
  PERFORM set_config('bos.organization_id', '', true);
END;
$$;
