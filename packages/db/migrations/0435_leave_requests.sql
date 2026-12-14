-- 0435_leave_requests (P7 unit H12): leave requests. An overlap with another live request of the same employee is
-- refused by the service under a lock on the employees row, not by a constraint. Names are mirrored in
-- src/schema/leave-requests.ts. The reason is redacted from the audit trail; days are numeric(6,2).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."leave_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"policy_id" uuid,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"start_part" text DEFAULT 'full' NOT NULL,
	"end_part" text DEFAULT 'full' NOT NULL,
	"days_counted" numeric(6, 2) NOT NULL,
	"calendar_snapshot" jsonb,
	"conflict_snapshot" jsonb,
	"reason" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"approval_request_id" uuid,
	"filed_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"cancel_reason" text,
	"evidence_seen_by" uuid,
	"evidence_seen_at" timestamp with time zone,
	"reason_purged_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_requests_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "leave_requests_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_requests_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "leave_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "leave_requests_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "leave_requests_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_requests_leave_type_fk" FOREIGN KEY ("tenant_id", "organization_id", "leave_type_id") REFERENCES "app"."leave_types"("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_requests_policy_fk" FOREIGN KEY ("tenant_id", "organization_id", "policy_id") REFERENCES "app"."leave_type_policies"("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_requests_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "leave_requests_filed_by_user_fk" FOREIGN KEY ("tenant_id", "filed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "leave_requests_evidence_seen_by_user_fk" FOREIGN KEY ("tenant_id", "evidence_seen_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "leave_requests_status_check" CHECK ("status" in ('draft', 'submitted', 'manager_approved', 'approved', 'returned', 'rejected', 'cancelled', 'cancel_requested')),
	CONSTRAINT "leave_requests_start_part_check" CHECK ("start_part" in ('full', 'first_half', 'second_half')),
	CONSTRAINT "leave_requests_end_part_check" CHECK ("end_part" in ('full', 'first_half', 'second_half')),
	CONSTRAINT "leave_requests_dates_check" CHECK ("end_date" >= "start_date"),
	CONSTRAINT "leave_requests_parts_check" CHECK (("start_date" = "end_date" AND "start_part" = "end_part") OR ("start_date" < "end_date" AND "start_part" in ('full', 'second_half') AND "end_part" in ('full', 'first_half'))),
	CONSTRAINT "leave_requests_days_counted_check" CHECK ("days_counted" >= 0),
	CONSTRAINT "leave_requests_evidence_seen_check" CHECK (("evidence_seen_by" IS NULL) = ("evidence_seen_at" IS NULL)),
	CONSTRAINT "leave_requests_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "leave_requests_tenant_org_employee_start_idx" ON "app"."leave_requests" USING btree ("tenant_id","organization_id","employee_id","start_date");
--> statement-breakpoint
CREATE INDEX "leave_requests_tenant_org_status_idx" ON "app"."leave_requests" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
CREATE INDEX "leave_requests_tenant_org_dates_idx" ON "app"."leave_requests" USING btree ("tenant_id","organization_id","start_date","end_date");
--> statement-breakpoint
SELECT audit.attach('app.leave_requests', ARRAY['reason']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.leave_requests');
