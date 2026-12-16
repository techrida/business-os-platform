-- Links a project to the signed contract of its sales order (C17, US-218, US-301). Set when a handover is accepted
-- (the order already has a signed contract) or when the contract is signed later. Nullable: projects without a
-- contract keep NULL. projects_contract_fk is not modelled in Drizzle: contracts.ts imports projects.ts, so the
-- reverse key would make a type cycle (same rule as projects_handover_fk, see src/schema/projects.ts).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD COLUMN "contract_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_contract_fk" FOREIGN KEY ("tenant_id", "organization_id", "contract_id") REFERENCES "app"."contracts"("tenant_id", "organization_id", "id");
