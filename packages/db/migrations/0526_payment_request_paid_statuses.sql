-- 0526_payment_request_paid_statuses: a payment request can now be part paid or paid (P7 unit F11). Its status
-- follows the confirmed payouts; the unpaid remainder of a part-paid request can be closed short, which records the
-- amount, the reason, who and when (all four or none, and only on a paid request). Existing rows keep their values.
ALTER TABLE "app"."payment_requests" ADD COLUMN "closed_short_amount" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "app"."payment_requests" ADD COLUMN "closed_short_reason" text;
--> statement-breakpoint
ALTER TABLE "app"."payment_requests" ADD COLUMN "closed_short_by" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payment_requests" ADD COLUMN "closed_short_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app"."payment_requests" DROP CONSTRAINT "payment_requests_status_check";
--> statement-breakpoint
ALTER TABLE "app"."payment_requests" ADD CONSTRAINT "payment_requests_status_check" CHECK ("status" in ('draft', 'pending_approval', 'approved', 'partially_paid', 'paid', 'rejected', 'cancelled'));
--> statement-breakpoint
ALTER TABLE "app"."payment_requests" ADD CONSTRAINT "payment_requests_closed_short_by_user_fk" FOREIGN KEY ("tenant_id", "closed_short_by") REFERENCES "app"."users"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payment_requests" ADD CONSTRAINT "payment_requests_closed_short_check" CHECK (("closed_short_amount" IS NULL) = ("closed_short_reason" IS NULL) AND ("closed_short_amount" IS NULL) = ("closed_short_by" IS NULL) AND ("closed_short_amount" IS NULL) = ("closed_short_at" IS NULL) AND ("closed_short_amount" IS NULL OR ("closed_short_amount" > 0 AND "status" = 'paid')));
--> statement-breakpoint
