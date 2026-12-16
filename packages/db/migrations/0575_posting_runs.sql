-- 0575_posting_runs (P7 unit F08): one row per run of the ledger rebuild job. A run builds one generation of
-- journals from the posting events (kind rebuild), or the last generation with journal numbers when the books open
-- (kind go_live). One running run per entity. The report holds the tie-outs of the run.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."posting_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"generation" integer NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"started_by" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"cutoff_created_at" timestamp with time zone,
	"last_event_id" uuid,
	"event_count" integer DEFAULT 0 NOT NULL,
	"journal_count" integer DEFAULT 0 NOT NULL,
	"exception_count" integer DEFAULT 0 NOT NULL,
	"report" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posting_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "posting_runs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "posting_runs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "posting_runs_kind_check" CHECK ("kind" in ('rebuild', 'go_live', 'repost')),
	CONSTRAINT "posting_runs_status_check" CHECK ("status" in ('running', 'clean', 'not_clean', 'failed')),
	CONSTRAINT "posting_runs_started_by_user_fk" FOREIGN KEY ("tenant_id", "started_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "posting_runs_finished_check" CHECK (("status" = 'running') = ("finished_at" IS NULL)),
	CONSTRAINT "posting_runs_generation_check" CHECK ("generation" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "posting_runs_tenant_org_running_unique" ON "app"."posting_runs" USING btree ("tenant_id","organization_id") WHERE "status" = 'running';
--> statement-breakpoint
CREATE INDEX "posting_runs_tenant_org_started_idx" ON "app"."posting_runs" USING btree ("tenant_id","organization_id","started_at");
--> statement-breakpoint
SELECT audit.attach('app.posting_runs');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.posting_runs');
