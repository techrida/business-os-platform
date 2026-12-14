-- P7-F13: a payout line can pay an advance request. A line with source_kind 'advance' names no payment request
-- line and no open item: an advance request has no lines, and its open item exists only after the payout is
-- confirmed. Only the CHECK widens; every existing row already satisfies the wider list.
--
-- Runs as bos_owner, in the migrator's one transaction, split at the breakpoint comments (same rule as 0000).

ALTER TABLE "app"."payout_lines" DROP CONSTRAINT "payout_lines_source_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD CONSTRAINT "payout_lines_source_kind_check" CHECK ("source_kind" in ('payment_request_line', 'open_item', 'advance'));
