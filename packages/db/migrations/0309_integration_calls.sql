-- 0309_integration_calls (P7 unit X-S06): the log of every call through the adapter frame. Direction out is
-- a queued request to an outside system (retried with back-off, then dead); direction in is a received
-- message, whose provider id is the idempotency key, so a replay is refused by the unique key. Summaries
-- hold no secret and no file bytes; the call input is stored sealed so a dead call can be retried. A log,
-- so no audit trigger (check-audit allowlist); a retry is audited by audit.record.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."integration_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"operation" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"input_ciphertext" bytea,
	"request_summary" jsonb,
	"response_summary" jsonb,
	"external_ref" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "integration_calls_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "integration_calls_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "integration_calls_connection_fk" FOREIGN KEY ("tenant_id", "organization_id", "connection_id") REFERENCES "app"."integration_connections"("tenant_id", "organization_id", "id"),
	CONSTRAINT "integration_calls_tenant_connection_direction_key_unique" UNIQUE("tenant_id", "connection_id", "direction", "idempotency_key"),
	CONSTRAINT "integration_calls_direction_check" CHECK ("direction" in ('out', 'in')),
	CONSTRAINT "integration_calls_status_check" CHECK ("status" in ('queued', 'running', 'succeeded', 'dead'))
);
--> statement-breakpoint
CREATE INDEX "integration_calls_queued_next_attempt_idx" ON "app"."integration_calls" USING btree ("next_attempt_at") WHERE "status" = 'queued';
--> statement-breakpoint
CREATE INDEX "integration_calls_running_claimed_idx" ON "app"."integration_calls" USING btree ("claimed_at") WHERE "status" = 'running';
--> statement-breakpoint
CREATE INDEX "integration_calls_tenant_connection_created_idx" ON "app"."integration_calls" USING btree ("tenant_id","connection_id","created_at" DESC);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.integration_calls');
