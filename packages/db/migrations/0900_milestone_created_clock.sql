-- C30: a milestone's created_at is the moment of the insert, not the start of its transaction. The insert runs after
-- the project lock (pm-milestones.service.ts create), so created_at orders milestones against a UAT sign-off, which
-- also writes its time under that lock. The deferred-billing cut-off (uat-billing.ts plannedUatLines) compares the two.
ALTER TABLE "app"."project_milestones" ALTER COLUMN "created_at" SET DEFAULT clock_timestamp();
