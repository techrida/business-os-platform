-- 0307_webhook_deliveries: one row per attempt record of sending one domain event to one webhook (unit X-S04).
-- Written by the fan-out job (replay_seq 0) and by a replay (replay_seq + 1); drained by the webhooks.deliver job with
-- the same claim columns as app.outbox (0005): pending -> sending -> delivered, or back to pending with a backoff,
-- or dead after the fifth failure. Rewritten on every attempt, so it has no audit trigger and is on the check-audit
-- allowlist, like app.outbox; a replay is audited with audit.record. Both parents are keyed by
-- (tenant_id, organization_id, id), so a delivery, its webhook and its event always share one tenant and one entity.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"replay_seq" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"response_status" integer,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_deliveries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "webhook_deliveries_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "webhook_deliveries_subscription_fk" FOREIGN KEY ("tenant_id", "organization_id", "subscription_id") REFERENCES "app"."webhook_subscriptions"("tenant_id", "organization_id", "id"),
	CONSTRAINT "webhook_deliveries_event_fk" FOREIGN KEY ("tenant_id", "organization_id", "event_id") REFERENCES "app"."domain_events"("tenant_id", "organization_id", "id"),
	CONSTRAINT "webhook_deliveries_tenant_subscription_event_replay_unique" UNIQUE("tenant_id", "subscription_id", "event_id", "replay_seq"),
	CONSTRAINT "webhook_deliveries_status_check" CHECK ("status" in ('pending', 'sending', 'delivered', 'dead'))
);
--> statement-breakpoint
CREATE INDEX "webhook_deliveries_pending_next_attempt_idx" ON "app"."webhook_deliveries" USING btree ("next_attempt_at") WHERE "status" = 'pending';
--> statement-breakpoint
CREATE INDEX "webhook_deliveries_sending_claimed_idx" ON "app"."webhook_deliveries" USING btree ("claimed_at") WHERE "status" = 'sending';
--> statement-breakpoint
CREATE INDEX "webhook_deliveries_tenant_subscription_created_idx" ON "app"."webhook_deliveries" USING btree ("tenant_id","subscription_id","created_at" DESC);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.webhook_deliveries');
