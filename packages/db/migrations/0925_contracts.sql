-- 0925_contracts (P7 unit C14): contracts with customers and their versions. A commercial contract comes from an
-- accepted quotation version (one live contract per quotation). A version is created draft; once it leaves draft or
-- returned its content (clauses, merged values, amounts, template snapshot, content hash) never changes
-- (contract_versions_guard). contracts.status is stored and kept by the services and the contract jobs (CH-7).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."contracts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" text NOT NULL,
	"seq" bigint NOT NULL,
	"fiscal_year" text NOT NULL,
	"contract_type" text NOT NULL,
	"customer_party_id" uuid,
	"customer_party_kind" text GENERATED ALWAYS AS ('customer') STORED,
	"contact_id" uuid,
	"quotation_id" uuid,
	"sales_order_id" uuid,
	"project_id" uuid,
	"title" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_version_id" uuid,
	"effective_from" date,
	"effective_to" date,
	"terminated_at" timestamp with time zone,
	"terminate_reason" text,
	"end_notice_sent_at" timestamp with time zone,
	"owner_user_id" uuid NOT NULL,
	"department_id" uuid,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contracts_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "contracts_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "contracts_tenant_org_number_unique" UNIQUE("tenant_id", "organization_id", "number"),
	CONSTRAINT "contracts_tenant_org_fy_seq_unique" UNIQUE("tenant_id", "organization_id", "fiscal_year", "seq"),
	CONSTRAINT "contracts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "contracts_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "contracts_customer_party_fk" FOREIGN KEY ("tenant_id", "customer_party_id", "customer_party_kind") REFERENCES "app"."parties"("tenant_id", "id", "kind"),
	CONSTRAINT "contracts_customer_fk" FOREIGN KEY ("tenant_id", "customer_party_id") REFERENCES "app"."customers"("tenant_id", "id"),
	CONSTRAINT "contracts_contact_fk" FOREIGN KEY ("tenant_id", "contact_id") REFERENCES "app"."customer_contacts"("tenant_id", "id"),
	CONSTRAINT "contracts_quotation_fk" FOREIGN KEY ("tenant_id", "organization_id", "quotation_id") REFERENCES "app"."quotations"("tenant_id", "organization_id", "id"),
	CONSTRAINT "contracts_sales_order_fk" FOREIGN KEY ("tenant_id", "organization_id", "sales_order_id") REFERENCES "app"."sales_orders"("tenant_id", "organization_id", "id"),
	CONSTRAINT "contracts_project_fk" FOREIGN KEY ("tenant_id", "organization_id", "project_id") REFERENCES "app"."projects"("tenant_id", "organization_id", "id"),
	CONSTRAINT "contracts_owner_user_fk" FOREIGN KEY ("tenant_id", "owner_user_id") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "contracts_department_fk" FOREIGN KEY ("tenant_id", "organization_id", "department_id") REFERENCES "app"."departments"("tenant_id", "organization_id", "id"),
	CONSTRAINT "contracts_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "contracts_contract_type_check" CHECK ("contract_type" in ('fixed_price', 'time_material', 'retainer_amc', 'subscription', 'hardware_sale', 'nda', 'sla', 'partnership')),
	CONSTRAINT "contracts_customer_check" CHECK ("customer_party_id" IS NOT NULL),
	CONSTRAINT "contracts_title_check" CHECK (btrim("title") <> '' AND length("title") <= 200),
	CONSTRAINT "contracts_status_check" CHECK ("status" in ('draft', 'active', 'expired', 'terminated', 'cancelled')),
	CONSTRAINT "contracts_effective_dates_check" CHECK ("effective_to" IS NULL OR "effective_from" IS NULL OR "effective_to" >= "effective_from"),
	CONSTRAINT "contracts_commercial_quotation_check" CHECK ("contract_type" NOT IN ('fixed_price', 'time_material', 'retainer_amc', 'subscription', 'hardware_sale') OR "quotation_id" IS NOT NULL),
	CONSTRAINT "contracts_terminated_check" CHECK (("status" = 'terminated') = ("terminated_at" IS NOT NULL AND "terminate_reason" IS NOT NULL)),
	CONSTRAINT "contracts_fiscal_year_check" CHECK ("seq" >= 1 AND "fiscal_year" ~ '^[0-9]{4}/[0-9]{2}$'),
	CONSTRAINT "contracts_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "app"."contract_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"quotation_version_id" uuid,
	"template_id" uuid NOT NULL,
	"template_snapshot" jsonb NOT NULL,
	"clauses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"merged_values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"clauses_edited" boolean DEFAULT false NOT NULL,
	"change_reason" text,
	"currency" char(3),
	"amount" numeric(18, 2),
	"amount_npr" numeric(18, 2),
	"content_sha256" bytea,
	"rendered_document_id" uuid,
	"rendered_sha256" bytea,
	"render_state" text DEFAULT 'none' NOT NULL,
	"render_attempts" integer DEFAULT 0 NOT NULL,
	"render_claimed_at" timestamp with time zone,
	"approval_request_id" uuid,
	"submitted_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"signed_at" timestamp with time zone,
	"signed_via" text,
	"signed_copy_document_id" uuid,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contract_versions_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "contract_versions_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "contract_versions_tenant_org_contract_version_no_unique" UNIQUE("tenant_id", "organization_id", "contract_id", "version_no"),
	CONSTRAINT "contract_versions_tenant_org_contract_id_unique" UNIQUE("tenant_id", "organization_id", "contract_id", "id"),
	CONSTRAINT "contract_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "contract_versions_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "contract_versions_contract_fk" FOREIGN KEY ("tenant_id", "organization_id", "contract_id") REFERENCES "app"."contracts"("tenant_id", "organization_id", "id"),
	CONSTRAINT "contract_versions_quotation_version_fk" FOREIGN KEY ("tenant_id", "organization_id", "quotation_version_id") REFERENCES "app"."quotation_versions"("tenant_id", "organization_id", "id"),
	CONSTRAINT "contract_versions_template_fk" FOREIGN KEY ("tenant_id", "organization_id", "template_id") REFERENCES "app"."document_templates"("tenant_id", "organization_id", "id"),
	CONSTRAINT "contract_versions_rendered_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "rendered_document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "contract_versions_approval_request_fk" FOREIGN KEY ("tenant_id", "organization_id", "approval_request_id") REFERENCES "app"."approval_requests"("tenant_id", "organization_id", "id"),
	CONSTRAINT "contract_versions_signed_copy_fk" FOREIGN KEY ("tenant_id", "organization_id", "signed_copy_document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "contract_versions_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "contract_versions_version_no_check" CHECK ("version_no" >= 1),
	CONSTRAINT "contract_versions_status_check" CHECK ("status" in ('draft', 'pending_approval', 'approved', 'returned', 'rejected', 'out_for_signature', 'signed', 'declined', 'expired', 'superseded', 'discarded')),
	CONSTRAINT "contract_versions_change_reason_check" CHECK ("version_no" = 1 OR btrim(coalesce("change_reason", '')) <> ''),
	CONSTRAINT "contract_versions_currency_check" CHECK ("currency" in ('NPR', 'INR', 'USD')),
	CONSTRAINT "contract_versions_render_state_check" CHECK ("render_state" in ('none', 'pending', 'rendered', 'failed')),
	CONSTRAINT "contract_versions_render_attempts_check" CHECK ("render_attempts" >= 0),
	CONSTRAINT "contract_versions_signed_via_check" CHECK ("signed_via" in ('in_app', 'upload')),
	CONSTRAINT "contract_versions_signed_check" CHECK ("status" <> 'signed' OR ("signed_at" IS NOT NULL AND "signed_via" IS NOT NULL)),
	CONSTRAINT "contract_versions_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "app"."contracts" ADD CONSTRAINT "contracts_current_version_fk" FOREIGN KEY ("tenant_id", "organization_id", "id", "current_version_id") REFERENCES "app"."contract_versions"("tenant_id", "organization_id", "contract_id", "id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE UNIQUE INDEX "contracts_one_live_per_quotation_idx" ON "app"."contracts" USING btree ("tenant_id", "organization_id", "quotation_id") WHERE "quotation_id" IS NOT NULL AND "status" <> 'cancelled';
--> statement-breakpoint
CREATE INDEX "contracts_tenant_customer_party_idx" ON "app"."contracts" USING btree ("tenant_id", "customer_party_id");
--> statement-breakpoint
CREATE INDEX "contracts_tenant_org_status_idx" ON "app"."contracts" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX "contract_versions_one_live_idx" ON "app"."contract_versions" USING btree ("tenant_id", "contract_id") WHERE "status" IN ('draft', 'pending_approval', 'returned', 'approved', 'out_for_signature');
--> statement-breakpoint
CREATE FUNCTION "app"."contract_versions_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."status" <> 'draft' THEN
			RAISE EXCEPTION 'contract version % must be created as draft, not %', NEW."id", NEW."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_versions_insert_draft_check';
		END IF;
		RETURN NEW;
	END IF;
	IF TG_OP = 'DELETE' THEN
		IF OLD."status" NOT IN ('draft', 'returned') THEN
			RAISE EXCEPTION 'contract version % is % and cannot be deleted', OLD."id", OLD."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_versions_frozen_check';
		END IF;
		RETURN OLD;
	END IF;
	IF OLD."status" IN ('draft', 'returned') THEN
		RETURN NEW;
	END IF;
	-- A decided version never becomes editable again, directly or through a fresh approval: only a version in
	-- approval may be returned, and only an editable one (handled above) may enter approval.
	IF NEW."status" IS DISTINCT FROM OLD."status" AND (
		NEW."status" IN ('draft', 'pending_approval')
		OR (NEW."status" = 'returned' AND OLD."status" <> 'pending_approval')
	) THEN
		RAISE EXCEPTION 'contract version % is % and cannot become % again', OLD."id", OLD."status", NEW."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_versions_frozen_check';
	END IF;
	IF OLD."contract_id" IS DISTINCT FROM NEW."contract_id"
		OR OLD."version_no" IS DISTINCT FROM NEW."version_no"
		OR OLD."quotation_version_id" IS DISTINCT FROM NEW."quotation_version_id"
		OR OLD."template_id" IS DISTINCT FROM NEW."template_id"
		OR OLD."template_snapshot" IS DISTINCT FROM NEW."template_snapshot"
		OR OLD."clauses" IS DISTINCT FROM NEW."clauses"
		OR OLD."merged_values" IS DISTINCT FROM NEW."merged_values"
		OR OLD."clauses_edited" IS DISTINCT FROM NEW."clauses_edited"
		OR OLD."change_reason" IS DISTINCT FROM NEW."change_reason"
		OR OLD."currency" IS DISTINCT FROM NEW."currency"
		OR OLD."amount" IS DISTINCT FROM NEW."amount"
		OR OLD."amount_npr" IS DISTINCT FROM NEW."amount_npr"
		OR OLD."content_sha256" IS DISTINCT FROM NEW."content_sha256" THEN
		RAISE EXCEPTION 'contract version %: the content is frozen once the version leaves draft', OLD."id"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_versions_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."contract_versions_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "contract_versions_guard" BEFORE INSERT OR UPDATE OR DELETE ON "app"."contract_versions"
FOR EACH ROW EXECUTE FUNCTION "app"."contract_versions_guard"();
--> statement-breakpoint
SELECT audit.attach('app.contracts');
--> statement-breakpoint
SELECT audit.attach('app.contract_versions');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.contracts');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.contract_versions');
