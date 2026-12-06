-- 0873_payment_rejection_reason_shared: whether a rejection's reason may be shown to the customer (C18, US-306).
--   * Stamped true in the reject UPDATE only when the per-company switch outbound.payment_notices is on at that
--     moment; false otherwise. The portal list and the payment-rejected email show the reason only when it is true.
--   * payments_guard (0022) freezes it with every other column once the payment leaves submitted, so it never
--     changes later: a rejection made while the switch was off never shows its reason, even after the switch is on.
--   * payments_rejection_reason_shared_check: only a rejected payment can share a reason.
-- Every existing row is false.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."payments" ADD COLUMN "rejection_reason_shared" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."payments" ADD CONSTRAINT "payments_rejection_reason_shared_check" CHECK (NOT "rejection_reason_shared" OR "status" = 'rejected');
