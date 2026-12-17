-- 0405_people_reach_indexes (P7 unit H04): two partial indexes on the functional manager rows, for the team reach
-- subquery of record-reach.ts (managedViaSql) and its reader query. One starts from the manager, one from the report.
-- No data change. Names are mirrored in src/schema/people-structure.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE INDEX "employee_manager_assignments_tenant_org_manager_from_idx" ON "app"."employee_manager_assignments" USING btree ("tenant_id", "organization_id", "manager_employee_id", "effective_from") WHERE "kind" = 'functional';
--> statement-breakpoint
CREATE INDEX "employee_manager_assignments_tenant_org_employee_functional_idx" ON "app"."employee_manager_assignments" USING btree ("tenant_id", "organization_id", "employee_id", "effective_from") WHERE "kind" = 'functional';
