-- 0955_user_sign_ins: one row per sign-in of a person to the workspace or the portal (unit C08, US-104). Written by
-- the API when the BFF reports a new session; read by the person's own "Recent sign-ins" list; rows older than
-- 180 days are deleted by the sign-in-log-prune job. A log, so no audit trigger (AUDIT_ALLOWLIST).
CREATE TABLE "app"."user_sign_ins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"app" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip" text,
	"user_agent" text,
	"session_ref" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_sign_ins_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "user_sign_ins_user_fk" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "user_sign_ins_app_check" CHECK ("app" IN ('workspace', 'portal')),
	CONSTRAINT "user_sign_ins_user_agent_check" CHECK ("user_agent" IS NULL OR length("user_agent") <= 500),
	CONSTRAINT "user_sign_ins_ip_check" CHECK ("ip" IS NULL OR length("ip") <= 64),
	CONSTRAINT "user_sign_ins_session_ref_check" CHECK ("session_ref" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE INDEX "user_sign_ins_tenant_user_at_idx" ON "app"."user_sign_ins" USING btree ("tenant_id", "user_id", "at");
--> statement-breakpoint
CREATE INDEX "user_sign_ins_tenant_user_ref_idx" ON "app"."user_sign_ins" USING btree ("tenant_id", "user_id", "session_ref");
--> statement-breakpoint
CREATE INDEX "user_sign_ins_at_idx" ON "app"."user_sign_ins" USING btree ("at");
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.user_sign_ins');
