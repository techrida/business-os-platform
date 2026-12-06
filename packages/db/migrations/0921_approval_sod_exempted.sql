-- 0921_approval_sod_exempted (unit C10, lead ruling R-91): the preparers a subject took off sod_user_ids under R-66
-- (the sole present Founder of the entity may approve what was made there). The exemption is checked again when they
-- decide: if the Founder is no longer the entity's only present member, act() refuses them as separation of duties.
-- Existing requests exempted nobody, so the column starts empty for them.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."approval_requests" ADD COLUMN "sod_exempted_user_ids" uuid[] DEFAULT '{}' NOT NULL;
