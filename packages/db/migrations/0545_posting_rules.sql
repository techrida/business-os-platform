-- 0545_posting_rules (P7 unit F06): posting rule sets and their rules (which account each component of each event
-- type posts to), and posting exceptions (an event the rules could not post). Rules are frozen once their set leaves
-- draft. Also adds the foreign key from journals.rule_set_id, which 0520 left as a plain uuid.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."posting_rule_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"effective_from" date,
	"is_example" boolean DEFAULT false NOT NULL,
	"signoff_id" uuid,
	"approval_request_id" uuid,
	"created_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posting_rule_sets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "posting_rule_sets_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "posting_rule_sets_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "posting_rule_sets_status_check" CHECK ("status" in ('draft', 'pending_approval', 'active', 'retired')),
	CONSTRAINT "posting_rule_sets_signoff_fk" FOREIGN KEY ("tenant_id", "organization_id", "signoff_id") REFERENCES "app"."adviser_signoffs"("tenant_id", "organization_id", "id"),
	CONSTRAINT "posting_rule_sets_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "posting_rule_sets_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "posting_rule_sets_tenant_org_version_unique" UNIQUE("tenant_id", "organization_id", "version"),
	CONSTRAINT "posting_rule_sets_version_check" CHECK ("version" >= 1),
	CONSTRAINT "posting_rule_sets_effective_from_check" CHECK ("status" = 'draft' OR "effective_from" IS NOT NULL),
	CONSTRAINT "posting_rule_sets_row_version_check" CHECK ("row_version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "posting_rule_sets_tenant_org_active_from_unique" ON "app"."posting_rule_sets" USING btree ("tenant_id","organization_id","effective_from") WHERE "status" = 'active';
--> statement-breakpoint
CREATE UNIQUE INDEX "posting_rule_sets_tenant_org_draft_unique" ON "app"."posting_rule_sets" USING btree ("tenant_id","organization_id") WHERE "status" in ('draft', 'pending_approval');
--> statement-breakpoint
SELECT audit.attach('app.posting_rule_sets');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.posting_rule_sets');
--> statement-breakpoint
CREATE TABLE "app"."posting_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"rule_set_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"component_key" text NOT NULL,
	"line_no" integer NOT NULL,
	"side" text NOT NULL,
	"account_source" text NOT NULL,
	"role_key" text,
	"link_purpose" text,
	"gl_account_id" uuid,
	"condition" jsonb,
	"carry_dimensions" text[] DEFAULT '{}' NOT NULL,
	"memo_template" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posting_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "posting_rules_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "posting_rules_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "posting_rules_rule_set_fk" FOREIGN KEY ("tenant_id", "organization_id", "rule_set_id") REFERENCES "app"."posting_rule_sets"("tenant_id", "organization_id", "id"),
	CONSTRAINT "posting_rules_side_check" CHECK ("side" in ('debit', 'credit')),
	CONSTRAINT "posting_rules_account_source_check" CHECK ("account_source" in ('role', 'link', 'fixed')),
	CONSTRAINT "posting_rules_gl_account_fk" FOREIGN KEY ("tenant_id", "organization_id", "gl_account_id") REFERENCES "app"."gl_accounts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "posting_rules_tenant_org_set_event_component_line_unique" UNIQUE("tenant_id", "organization_id", "rule_set_id", "event_type", "component_key", "line_no"),
	CONSTRAINT "posting_rules_account_source_match_check" CHECK (("account_source" = 'role') = ("role_key" IS NOT NULL) AND ("account_source" = 'link') = ("link_purpose" IS NOT NULL) AND ("account_source" = 'fixed') = ("gl_account_id" IS NOT NULL)),
	CONSTRAINT "posting_rules_line_no_check" CHECK ("line_no" >= 1)
);
--> statement-breakpoint
CREATE INDEX "posting_rules_tenant_org_set_event_idx" ON "app"."posting_rules" USING btree ("tenant_id","organization_id","rule_set_id","event_type");
--> statement-breakpoint
SELECT audit.attach('app.posting_rules');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.posting_rules');
--> statement-breakpoint
-- Rules are frozen once their set leaves draft: an insert, update or delete of a rule whose set (old or new) is not
-- draft is refused. Test seeding inserts the rules while the set is draft, then moves the set on.
CREATE FUNCTION "app"."posting_rules_frozen"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
DECLARE
	v_set uuid;
	v_status text;
BEGIN
	IF TG_OP = 'DELETE' THEN
		v_set := OLD.rule_set_id;
		SELECT s.status INTO v_status FROM app.posting_rule_sets s
		WHERE s.tenant_id = OLD.tenant_id AND s.organization_id = OLD.organization_id AND s.id = v_set;
	ELSE
		v_set := NEW.rule_set_id;
		SELECT s.status INTO v_status FROM app.posting_rule_sets s
		WHERE s.tenant_id = NEW.tenant_id AND s.organization_id = NEW.organization_id AND s.id = v_set;
	END IF;
	IF v_status IS DISTINCT FROM 'draft' THEN
		RAISE EXCEPTION 'posting rules of rule set % cannot change: the set is %', v_set, coalesce(v_status, 'missing')
			USING ERRCODE = 'check_violation';
	END IF;
	IF TG_OP = 'UPDATE' AND OLD.rule_set_id <> NEW.rule_set_id THEN
		v_set := OLD.rule_set_id;
		v_status := NULL;
		SELECT s.status INTO v_status FROM app.posting_rule_sets s
		WHERE s.tenant_id = OLD.tenant_id AND s.organization_id = OLD.organization_id AND s.id = v_set;
		IF v_status IS DISTINCT FROM 'draft' THEN
			RAISE EXCEPTION 'posting rules of rule set % cannot change: the set is %', v_set, coalesce(v_status, 'missing')
				USING ERRCODE = 'check_violation';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."posting_rules_frozen"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "posting_rules_frozen" BEFORE INSERT OR UPDATE OR DELETE ON "app"."posting_rules" FOR EACH ROW EXECUTE FUNCTION "app"."posting_rules_frozen"();
--> statement-breakpoint
CREATE TABLE "app"."posting_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"posting_event_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"code" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posting_exceptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "posting_exceptions_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "posting_exceptions_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "posting_exceptions_posting_event_fk" FOREIGN KEY ("tenant_id", "organization_id", "posting_event_id") REFERENCES "app"."posting_events"("tenant_id", "organization_id", "id"),
	CONSTRAINT "posting_exceptions_code_check" CHECK ("code" in ('NO_RULE', 'NO_ACCOUNT', 'UNBALANCED', 'PERIOD_CLOSED', 'PERIOD_NOT_SET_UP', 'SOURCE_MISSING', 'EXAMPLE_CONFIG', 'POSTING_REFUSED_BY_DATABASE')),
	CONSTRAINT "posting_exceptions_status_check" CHECK ("status" in ('open', 'resolved', 'ignored_with_reason')),
	CONSTRAINT "posting_exceptions_resolved_by_user_fk" FOREIGN KEY ("tenant_id", "resolved_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "posting_exceptions_reason_check" CHECK ("status" <> 'ignored_with_reason' OR ("reason" IS NOT NULL AND btrim("reason") <> '')),
	CONSTRAINT "posting_exceptions_resolved_check" CHECK (("status" = 'open') = ("resolved_at" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "posting_exceptions_tenant_org_event_generation_open_unique" ON "app"."posting_exceptions" USING btree ("tenant_id","organization_id","posting_event_id","generation") WHERE "status" = 'open';
--> statement-breakpoint
CREATE INDEX "posting_exceptions_tenant_org_status_idx" ON "app"."posting_exceptions" USING btree ("tenant_id","organization_id","status");
--> statement-breakpoint
SELECT audit.attach('app.posting_exceptions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.posting_exceptions');
--> statement-breakpoint
ALTER TABLE "app"."journals" ADD CONSTRAINT "journals_rule_set_fk" FOREIGN KEY ("tenant_id", "organization_id", "rule_set_id") REFERENCES "app"."posting_rule_sets"("tenant_id", "organization_id", "id");
