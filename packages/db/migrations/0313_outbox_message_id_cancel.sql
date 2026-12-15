-- X-C13: the outbox keeps the Message-ID it sends with (message_id, set when a drainer claims the row) and can cancel
-- an email that is queued or already claimed (status 'cancelled', cancelled_at). Additive: two nullable columns and a
-- wider status CHECK. app.outbox has no audit trigger, so no actor preamble.
ALTER TABLE "app"."outbox" ADD COLUMN "message_id" text;
--> statement-breakpoint
ALTER TABLE "app"."outbox" ADD COLUMN "cancelled_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app"."outbox" DROP CONSTRAINT "outbox_status_check";
--> statement-breakpoint
ALTER TABLE "app"."outbox" ADD CONSTRAINT "outbox_status_check" CHECK ("status" in ('pending', 'sending', 'sent', 'dead', 'cancelled'));
--> statement-breakpoint
ALTER TABLE "app"."outbox" ADD CONSTRAINT "outbox_cancelled_at_check" CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL));
