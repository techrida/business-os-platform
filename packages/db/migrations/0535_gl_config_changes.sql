-- 0535_gl_config_changes (P7 unit F04): a chart of accounts, account role or account link change that waits for a
-- second Finance person once the books are in trial or live. The approval request of document type
-- gl_config_change points at a row here. While the books are in setup a change applies at once and no row is written.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."gl_config_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"summary" text NOT NULL,
	"status" text DEFAULT 'pending_approval' NOT NULL,
	"approval_request_id" uuid,
	"requested_by" uuid NOT NULL,
	"applied_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gl_config_changes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "gl_config_changes_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "gl_config_changes_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "gl_config_changes_kind_check" CHECK ("kind" in ('account_create', 'account_update', 'account_retire', 'template_load', 'roles_set', 'links_set')),
	CONSTRAINT "gl_config_changes_status_check" CHECK ("status" in ('pending_approval', 'applied', 'rejected', 'withdrawn')),
	CONSTRAINT "gl_config_changes_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "gl_config_changes_requested_by_user_fk" FOREIGN KEY ("tenant_id", "requested_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "gl_config_changes_version_check" CHECK ("version" >= 1),
	CONSTRAINT "gl_config_changes_payload_check" CHECK (jsonb_typeof("payload") = 'object'),
	CONSTRAINT "gl_config_changes_applied_check" CHECK (("status" = 'applied') = ("applied_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "gl_config_changes_tenant_org_status_idx" ON "app"."gl_config_changes" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
SELECT audit.attach('app.gl_config_changes');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.gl_config_changes');
