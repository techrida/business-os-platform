-- 0985_user_invite_requests: an invitation whose requested roles exceed the inviter's live permissions waits here
-- for an eligible approver (an active founder, or a staff user holding admin.users.invite + admin.roles.write and a
-- superset of the requested grants). Tenant-scoped: an invite request grants access in the tenant, not one entity.
-- The employee_id links an invite started from Add employee; on approval the sent login is linked to that record.
--
-- status: pending_approval -> approved_sending (short tx before ZITADEL) -> sent, or rejected/cancelled. A ZITADEL
-- failure while sending puts the row back to pending_approval so an approver can retry.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."user_invite_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid,
	"email" text NOT NULL,
	"given_name" text NOT NULL,
	"family_name" text NOT NULL,
	"roles" text[] NOT NULL,
	"department_id" uuid,
	"level" text DEFAULT 'staff' NOT NULL,
	"status" text DEFAULT 'pending_approval' NOT NULL,
	"requested_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"rejection_reason" text,
	"resulting_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_invite_requests_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "user_invite_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "user_invite_requests_employee_fk" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "id"),
	CONSTRAINT "user_invite_requests_department_fk" FOREIGN KEY ("tenant_id", "department_id") REFERENCES "app"."departments"("tenant_id", "id"),
	CONSTRAINT "user_invite_requests_requested_by_fk" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "user_invite_requests_decided_by_fk" FOREIGN KEY ("tenant_id", "decided_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "user_invite_requests_resulting_user_fk" FOREIGN KEY ("tenant_id", "resulting_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "user_invite_requests_status_check" CHECK ("status" IN ('pending_approval', 'approved_sending', 'sent', 'rejected', 'cancelled')),
	CONSTRAINT "user_invite_requests_level_check" CHECK ("level" IN ('staff', 'manager', 'head')),
	CONSTRAINT "user_invite_requests_email_check" CHECK (length(btrim("email")) BETWEEN 1 AND 320),
	CONSTRAINT "user_invite_requests_given_name_check" CHECK (length(btrim("given_name")) BETWEEN 1 AND 200),
	CONSTRAINT "user_invite_requests_family_name_check" CHECK (length(btrim("family_name")) BETWEEN 1 AND 200),
	CONSTRAINT "user_invite_requests_rejection_reason_check" CHECK ("rejection_reason" IS NULL OR length("rejection_reason") <= 1000)
);
--> statement-breakpoint
CREATE INDEX "user_invite_requests_tenant_status_created_idx" ON "app"."user_invite_requests" USING btree ("tenant_id", "status", "created_at");
--> statement-breakpoint
CREATE INDEX "user_invite_requests_tenant_employee_idx" ON "app"."user_invite_requests" USING btree ("tenant_id", "employee_id");
--> statement-breakpoint
CREATE INDEX "user_invite_requests_tenant_requested_by_idx" ON "app"."user_invite_requests" USING btree ("tenant_id", "requested_by");
--> statement-breakpoint
SELECT audit.attach('app.user_invite_requests');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.user_invite_requests');
