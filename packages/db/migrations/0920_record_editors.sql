-- 0920_record_editors: who changed the content of a draft (unit C10, US-129). One row per person per version: the
-- first and last time their save changed a material field, and how many such saves. The approval submit adds every
-- recorded editor to the separation-of-duties list, so an editor cannot approve the version. subject_id has no foreign
-- key: one table serves quotation versions (C10) and contract versions (C15). Entity-owned, audited (a repeat edit
-- only moves last_edit_at and edit_count, which write no audit event), tenant policy. No data: the table starts empty.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."record_editors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"first_edit_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_edit_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edit_count" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "record_editors_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "record_editors_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "record_editors_tenant_org_subject_user_unique" UNIQUE("tenant_id", "organization_id", "subject_type", "subject_id", "user_id"),
	CONSTRAINT "record_editors_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "record_editors_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "record_editors_user_fk" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "record_editors_subject_type_check" CHECK ("subject_type" IN ('quotation_version', 'contract_version')),
	CONSTRAINT "record_editors_edit_count_check" CHECK ("edit_count" >= 1),
	CONSTRAINT "record_editors_edit_times_check" CHECK ("last_edit_at" >= "first_edit_at")
);
--> statement-breakpoint
SELECT audit.attach('app.record_editors', ignore => '{last_edit_at,edit_count,updated_at}');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.record_editors');
