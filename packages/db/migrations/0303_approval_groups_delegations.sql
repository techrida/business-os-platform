-- 0303_approval_groups_delegations (unit X-W04): approval group members get an optional window (valid_from, valid_to),
-- every delegation gets a required reason (existing rows read 'Not recorded'), and each approval request keeps the
-- names that were eligible per step at submit (eligible_snapshot, for the record only; nobody reads it to decide).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."approval_group_members" ADD COLUMN "valid_from" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app"."approval_group_members" ADD COLUMN "valid_to" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app"."approval_group_members" ADD CONSTRAINT "approval_group_members_valid_window_check" CHECK ("valid_from" IS NULL OR "valid_to" IS NULL OR "valid_to" > "valid_from");
--> statement-breakpoint
ALTER TABLE "app"."delegations" ADD COLUMN "reason" text DEFAULT 'Not recorded' NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."delegations" ALTER COLUMN "reason" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "app"."delegations" ADD CONSTRAINT "delegations_reason_check" CHECK (btrim("reason") <> '');
--> statement-breakpoint
ALTER TABLE "app"."approval_requests" ADD COLUMN "eligible_snapshot" jsonb;
