-- 0370_employees (P7 unit H02): the employee record, its identity numbers and its bank accounts.
-- An employee belongs to one legal entity and may have no login (user_id NULL). Identity numbers and bank account
-- numbers are stored as field-cipher bytes; the audit trail never holds them, nor the personal columns listed in
-- audit.attach below. Names are mirrored in src/schema/people.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_no" text NOT NULL,
	"user_id" uuid,
	"legal_name" text NOT NULL,
	"preferred_name" text,
	"work_email" text,
	"work_phone" text,
	"employment_type" text,
	"status" text DEFAULT 'onboarding' NOT NULL,
	"join_date" date,
	"probation_end_date" date,
	"confirmed_on" date,
	"exit_date" date,
	"exit_reason" text,
	"suspend_reason" text,
	"gender" text,
	"date_of_birth" date,
	"personal_email" text,
	"personal_phone" text,
	"current_address" jsonb,
	"permanent_address" jsonb,
	"emergency_contact" jsonb,
	"record_complete" boolean DEFAULT false NOT NULL,
	"previous_employee_id" uuid,
	"personal_purged_at" timestamp with time zone,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employees_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "employees_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "employees_tenant_org_employee_no_unique" UNIQUE("tenant_id", "organization_id", "employee_no"),
	CONSTRAINT "employees_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "employees_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "employees_user_fk" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "employees_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "employees_employment_type_check" CHECK ("employment_type" IS NULL OR "employment_type" in ('permanent', 'probation', 'contract', 'part_time', 'intern', 'consultant')),
	CONSTRAINT "employees_status_check" CHECK ("status" in ('onboarding', 'active', 'suspended', 'exited')),
	CONSTRAINT "employees_gender_check" CHECK ("gender" IS NULL OR "gender" in ('female', 'male', 'other', 'undisclosed')),
	CONSTRAINT "employees_employee_no_check" CHECK (length(btrim("employee_no")) BETWEEN 1 AND 40),
	CONSTRAINT "employees_legal_name_check" CHECK (length(btrim("legal_name")) BETWEEN 1 AND 200),
	CONSTRAINT "employees_exit_check" CHECK (("status" <> 'exited' OR "exit_date" IS NOT NULL) AND (("exit_date" IS NULL) = ("exit_reason" IS NULL))),
	CONSTRAINT "employees_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "app"."employees" ADD CONSTRAINT "employees_previous_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "previous_employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id");
--> statement-breakpoint
CREATE UNIQUE INDEX "employees_tenant_org_user_live_unique" ON "app"."employees" USING btree ("tenant_id", "organization_id", "user_id") WHERE "user_id" IS NOT NULL AND "status" <> 'exited';
--> statement-breakpoint
CREATE INDEX "employees_tenant_org_status_idx" ON "app"."employees" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
CREATE INDEX "employees_legal_name_trgm_idx" ON "app"."employees" USING gin ("legal_name" gin_trgm_ops);
--> statement-breakpoint
CREATE TABLE "app"."employee_identifiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value_enc" bytea,
	"last4" text,
	"purged_at" timestamp with time zone,
	"updated_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_identifiers_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "employee_identifiers_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_identifiers_tenant_org_employee_kind_unique" UNIQUE("tenant_id", "organization_id", "employee_id", "kind"),
	CONSTRAINT "employee_identifiers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "employee_identifiers_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "employee_identifiers_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_identifiers_updated_by_user_fk" FOREIGN KEY ("tenant_id", "updated_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "employee_identifiers_kind_check" CHECK ("kind" in ('pan', 'citizenship', 'ssf', 'passport', 'other')),
	CONSTRAINT "employee_identifiers_purged_check" CHECK (("purged_at" IS NULL) = ("value_enc" IS NOT NULL) AND ("value_enc" IS NULL) = ("last4" IS NULL)),
	CONSTRAINT "employee_identifiers_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "app"."employee_bank_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"bank_name" text NOT NULL,
	"branch" text,
	"account_name" text NOT NULL,
	"account_number_enc" bytea,
	"last4" text,
	"is_primary" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_bank_accounts_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "employee_bank_accounts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_bank_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "employee_bank_accounts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "employee_bank_accounts_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "employee_bank_accounts_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "employee_bank_accounts_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "employee_bank_accounts_retired_at_check" CHECK (("status" = 'retired') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "employee_bank_accounts_purged_check" CHECK (("purged_at" IS NULL) = ("account_number_enc" IS NOT NULL) AND ("account_number_enc" IS NULL) = ("last4" IS NULL)),
	CONSTRAINT "employee_bank_accounts_names_check" CHECK (length(btrim("bank_name")) > 0 AND length(btrim("account_name")) > 0),
	CONSTRAINT "employee_bank_accounts_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "employee_bank_accounts_one_primary_per_employee" ON "app"."employee_bank_accounts" USING btree ("tenant_id", "organization_id", "employee_id") WHERE "is_primary" AND "status" = 'active';
--> statement-breakpoint
CREATE INDEX "employee_bank_accounts_tenant_org_employee_idx" ON "app"."employee_bank_accounts" USING btree ("tenant_id", "organization_id", "employee_id");
--> statement-breakpoint
SELECT audit.attach('app.employees', ARRAY['gender', 'date_of_birth', 'personal_email', 'personal_phone', 'current_address', 'permanent_address', 'emergency_contact']);
--> statement-breakpoint
SELECT audit.attach('app.employee_identifiers', ARRAY['value_enc']);
--> statement-breakpoint
SELECT audit.attach('app.employee_bank_accounts', ARRAY['account_number_enc']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.employees');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.employee_identifiers');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.employee_bank_accounts');
