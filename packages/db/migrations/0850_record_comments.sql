-- 0850_record_comments: comments on business records (US-113, unit C01). One generic table for every module: a
-- comment names its parent by subject_type (a key of the API's comment subject registry) and subject_id (no FK: the
-- parent table differs per type). Plain text body, edited by its author, removed (never deleted) by its author or a
-- holder of comments.moderate. Mentions are a child table. Attachments are documents with owner_type
-- 'record_comment' and owner_id = record_comments.id (no table here). Entity-owned, audited, tenant row rule.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."record_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"body" text NOT NULL,
	"edited_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"removed_by" uuid,
	"remove_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "record_comments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "record_comments_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "record_comments_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "record_comments_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "record_comments_author_fk" FOREIGN KEY ("tenant_id", "author_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "record_comments_removed_by_fk" FOREIGN KEY ("tenant_id", "removed_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "record_comments_subject_type_check" CHECK ("subject_type" ~ '^[a-z][a-z0-9_]{1,39}$'),
	CONSTRAINT "record_comments_body_check" CHECK (length("body") BETWEEN 1 AND 10000),
	CONSTRAINT "record_comments_remove_reason_check" CHECK ("remove_reason" IS NULL OR length("remove_reason") BETWEEN 1 AND 1000),
	CONSTRAINT "record_comments_removed_check" CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL)),
	CONSTRAINT "record_comments_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "record_comments_subject_idx" ON "app"."record_comments" USING btree ("tenant_id", "organization_id", "subject_type", "subject_id", "created_at");
--> statement-breakpoint
SELECT audit.attach('app.record_comments');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.record_comments');
--> statement-breakpoint
CREATE TABLE "app"."record_comment_mentions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"comment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "record_comment_mentions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "record_comment_mentions_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "record_comment_mentions_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "record_comment_mentions_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "record_comment_mentions_comment_fk" FOREIGN KEY ("tenant_id", "organization_id", "comment_id") REFERENCES "app"."record_comments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "record_comment_mentions_user_fk" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "record_comment_mentions_tenant_comment_user_unique" UNIQUE("tenant_id", "comment_id", "user_id")
);
--> statement-breakpoint
SELECT audit.attach('app.record_comment_mentions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.record_comment_mentions');
