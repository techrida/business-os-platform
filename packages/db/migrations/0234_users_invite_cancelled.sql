-- PROD-U26: a staff row kept (closed) when its invitation was cancelled, because a record points at the person. The
-- ZITADEL user is gone, so the row can never be reactivated; the app shows "invite them again" instead. Cleared when
-- the row is used again (its status leaves inactive). Additive and safe to re-run.
ALTER TABLE "app"."users" ADD COLUMN IF NOT EXISTS "invite_cancelled_at" timestamptz;
