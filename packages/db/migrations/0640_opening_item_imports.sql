-- 0640_opening_item_imports (P7 unit F33): a previewed or committed CSV of opening receivables and payables (the
-- same single-table staging as party_import_batches), and at most one live opening journal per entity.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."opening_item_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"status" text DEFAULT 'previewed' NOT NULL,
	"file_name" text NOT NULL,
	"row_count" integer NOT NULL,
	"valid_count" integer NOT NULL,
	"error_count" integer NOT NULL,
	"rows" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"committed_by" uuid,
	"committed_at" timestamp with time zone,
	CONSTRAINT "opening_item_imports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "opening_item_imports_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "opening_item_imports_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "opening_item_imports_status_check" CHECK ("status" in ('previewed', 'committed', 'expired')),
	CONSTRAINT "opening_item_imports_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "opening_item_imports_committed_by_user_fk" FOREIGN KEY ("tenant_id", "committed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "opening_item_imports_file_name_check" CHECK (btrim("file_name") <> '' AND length("file_name") <= 200),
	CONSTRAINT "opening_item_imports_counts_check" CHECK ("row_count" between 0 and 2000 AND "valid_count" >= 0 AND "error_count" >= 0 AND "row_count" = "valid_count" + "error_count"),
	CONSTRAINT "opening_item_imports_rows_check" CHECK (jsonb_typeof("rows") = 'array'),
	CONSTRAINT "opening_item_imports_committed_check" CHECK (("status" = 'committed') = ("committed_at" IS NOT NULL AND "committed_by" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "opening_item_imports_tenant_org_created_idx" ON "app"."opening_item_imports" USING btree ("tenant_id","organization_id","created_at");
--> statement-breakpoint
SELECT audit.attach('app.opening_item_imports');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.opening_item_imports');
--> statement-breakpoint
-- At most one opening journal that is not discarded, rejected or reversed per entity. A reversal of the opening
-- journal (it keeps kind 'opening', F10 reverse step 5) is not counted.
CREATE UNIQUE INDEX "manual_journals_tenant_org_opening_unique" ON "app"."manual_journals" USING btree ("tenant_id","organization_id") WHERE "kind" = 'opening' AND "reverses_manual_journal_id" IS NULL AND "status" in ('draft', 'pending_approval', 'posted');
