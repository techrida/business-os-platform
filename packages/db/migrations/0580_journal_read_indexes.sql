-- 0580_journal_read_indexes (P7 unit F09): read indexes for the journals list (filter by type within a generation)
-- and for finding the journals of one source document.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE INDEX "journals_tenant_org_generation_type_idx" ON "app"."journals" USING btree ("tenant_id","organization_id","generation","journal_type");
--> statement-breakpoint
CREATE INDEX "journals_tenant_org_source_idx" ON "app"."journals" USING btree ("tenant_id","organization_id","source_type","source_id");
