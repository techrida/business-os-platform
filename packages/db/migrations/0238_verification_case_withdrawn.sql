-- PROD-U39: a KYB (verification) case can be withdrawn. Discarding a vendor that never finished KYB (archive from
-- draft or pending_kyc) closes its open case in the same transaction: no reviewer is left deciding a case for a
-- vendor that is gone. A withdrawn case keeps its checklist and files (retention); nothing moves it again.
-- Only the status CHECK changes; every existing row already satisfies the wider list.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

ALTER TABLE "app"."verification_cases" DROP CONSTRAINT "verification_cases_status_check";
--> statement-breakpoint
ALTER TABLE "app"."verification_cases" ADD CONSTRAINT "verification_cases_status_check" CHECK ("status" in ('draft', 'submitted', 'approved', 'rejected', 'expired', 'withdrawn'));
