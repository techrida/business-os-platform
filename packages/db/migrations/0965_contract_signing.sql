-- In-app contract signing (C16, US-202, card A-14). One signature request per send of an approved contract version,
-- its signers in signing order, and an append-only event log. The one-time portal code is kept only as a keyed hash
-- (code_hash, redacted from the audit trail); the code itself is never stored. A signer row is frozen once signed or
-- declined (contract_signers_guard). The executed copy is made by the contract-signing worker after the last signature, and only once every
-- drawn signature has passed its virus scan; copy_blocked_at marks a request whose drawn signature failed it (R-19).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."contract_signature_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"contract_version_id" uuid NOT NULL,
	"provider" text DEFAULT 'in_app' NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"document_sha256" bytea NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"sent_by" uuid NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reminded_at" timestamp with time zone,
	"completed_document_id" uuid,
	"completed_sha256" bytea,
	"completed_at" timestamp with time zone,
	"copy_blocked_at" timestamp with time zone,
	"void_reason" text,
	"voided_by" uuid,
	"voided_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contract_signature_requests_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "contract_signature_requests_tenant_org_id_unique" UNIQUE("tenant_id","organization_id","id"),
	CONSTRAINT "contract_signature_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "contract_signature_requests_tenant_org_fk" FOREIGN KEY ("tenant_id","organization_id") REFERENCES "app"."organizations"("tenant_id","id"),
	CONSTRAINT "contract_signature_requests_version_fk" FOREIGN KEY ("tenant_id","organization_id","contract_version_id") REFERENCES "app"."contract_versions"("tenant_id","organization_id","id"),
	CONSTRAINT "contract_signature_requests_sent_by_fk" FOREIGN KEY ("tenant_id","sent_by") REFERENCES "app"."users"("tenant_id","id"),
	CONSTRAINT "contract_signature_requests_completed_document_fk" FOREIGN KEY ("tenant_id","organization_id","completed_document_id") REFERENCES "app"."documents"("tenant_id","organization_id","id"),
	CONSTRAINT "contract_signature_requests_voided_by_fk" FOREIGN KEY ("tenant_id","voided_by") REFERENCES "app"."users"("tenant_id","id"),
	CONSTRAINT "contract_signature_requests_provider_check" CHECK ("provider" IN ('in_app')),
	CONSTRAINT "contract_signature_requests_status_check" CHECK ("status" IN ('sent', 'partially_signed', 'completed', 'declined', 'expired', 'voided')),
	CONSTRAINT "contract_signature_requests_completed_check" CHECK (("status" = 'completed') = ("completed_at" IS NOT NULL)),
	CONSTRAINT "contract_signature_requests_copy_blocked_check" CHECK ("copy_blocked_at" IS NULL OR ("status" = 'completed' AND "completed_document_id" IS NULL)),
	CONSTRAINT "contract_signature_requests_voided_check" CHECK (("status" = 'voided') = ("void_reason" IS NOT NULL AND "voided_by" IS NOT NULL AND "voided_at" IS NOT NULL)),
	CONSTRAINT "contract_signature_requests_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "contract_signature_requests_one_open_idx" ON "app"."contract_signature_requests" USING btree ("tenant_id","organization_id","contract_version_id") WHERE "status" IN ('sent', 'partially_signed');
--> statement-breakpoint
CREATE INDEX "contract_signature_requests_open_expires_idx" ON "app"."contract_signature_requests" USING btree ("expires_at") WHERE "status" IN ('sent', 'partially_signed');
--> statement-breakpoint
CREATE TABLE "app"."contract_signers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"party" text NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"title" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"method" text,
	"typed_name" text,
	"signature_document_id" uuid,
	"signed_at" timestamp with time zone,
	"decline_reason" text,
	"ip" text,
	"user_agent" text,
	"auth_time" timestamp with time zone,
	"consent_text_version" text,
	"code_hash" bytea,
	"code_sent_at" timestamp with time zone,
	"code_expires_at" timestamp with time zone,
	"code_attempts" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contract_signers_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "contract_signers_tenant_org_id_unique" UNIQUE("tenant_id","organization_id","id"),
	CONSTRAINT "contract_signers_tenant_org_request_seq_unique" UNIQUE("tenant_id","organization_id","request_id","seq"),
	CONSTRAINT "contract_signers_tenant_org_request_user_unique" UNIQUE("tenant_id","organization_id","request_id","user_id"),
	CONSTRAINT "contract_signers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "contract_signers_tenant_org_fk" FOREIGN KEY ("tenant_id","organization_id") REFERENCES "app"."organizations"("tenant_id","id"),
	CONSTRAINT "contract_signers_request_fk" FOREIGN KEY ("tenant_id","organization_id","request_id") REFERENCES "app"."contract_signature_requests"("tenant_id","organization_id","id"),
	CONSTRAINT "contract_signers_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "app"."users"("tenant_id","id"),
	CONSTRAINT "contract_signers_signature_document_fk" FOREIGN KEY ("tenant_id","organization_id","signature_document_id") REFERENCES "app"."documents"("tenant_id","organization_id","id"),
	CONSTRAINT "contract_signers_seq_check" CHECK ("seq" >= 1),
	CONSTRAINT "contract_signers_party_check" CHECK ("party" IN ('customer', 'company')),
	CONSTRAINT "contract_signers_status_check" CHECK ("status" IN ('pending', 'signed', 'declined')),
	CONSTRAINT "contract_signers_method_check" CHECK ("method" IN ('typed', 'drawn')),
	CONSTRAINT "contract_signers_signed_check" CHECK (("status" = 'signed') = ("signed_at" IS NOT NULL AND "method" IS NOT NULL)),
	CONSTRAINT "contract_signers_method_value_check" CHECK ("method" IS NULL OR ("method" = 'typed' AND "typed_name" IS NOT NULL) OR ("method" = 'drawn' AND "signature_document_id" IS NOT NULL)),
	CONSTRAINT "contract_signers_declined_check" CHECK (("status" = 'declined') = ("decline_reason" IS NOT NULL)),
	CONSTRAINT "contract_signers_code_attempts_check" CHECK ("code_attempts" >= 0),
	CONSTRAINT "contract_signers_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE FUNCTION "app"."contract_signers_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		IF OLD."status" IN ('signed', 'declined') THEN
			RAISE EXCEPTION 'contract signer % is % and cannot be deleted', OLD."id", OLD."status"
				USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_signers_frozen_check';
		END IF;
		RETURN OLD;
	END IF;
	IF OLD."status" IN ('signed', 'declined') THEN
		RAISE EXCEPTION 'contract signer % is % and cannot be changed', OLD."id", OLD."status"
			USING ERRCODE = 'check_violation', CONSTRAINT = 'contract_signers_frozen_check';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."contract_signers_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "contract_signers_guard" BEFORE UPDATE OR DELETE ON "app"."contract_signers"
FOR EACH ROW EXECUTE FUNCTION "app"."contract_signers_guard"();
--> statement-breakpoint
CREATE TABLE "app"."contract_signature_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"signer_id" uuid,
	"kind" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"ip" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contract_signature_events_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "contract_signature_events_tenant_org_id_unique" UNIQUE("tenant_id","organization_id","id"),
	CONSTRAINT "contract_signature_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "contract_signature_events_tenant_org_fk" FOREIGN KEY ("tenant_id","organization_id") REFERENCES "app"."organizations"("tenant_id","id"),
	CONSTRAINT "contract_signature_events_request_fk" FOREIGN KEY ("tenant_id","organization_id","request_id") REFERENCES "app"."contract_signature_requests"("tenant_id","organization_id","id"),
	CONSTRAINT "contract_signature_events_signer_fk" FOREIGN KEY ("tenant_id","organization_id","signer_id") REFERENCES "app"."contract_signers"("tenant_id","organization_id","id"),
	CONSTRAINT "contract_signature_events_kind_check" CHECK ("kind" IN ('created', 'sent', 'viewed', 'code_sent', 'signed', 'declined', 'reminded', 'expired', 'voided', 'completed', 'provider_event')),
	CONSTRAINT "contract_signature_events_actor_kind_check" CHECK ("actor_kind" IN ('user', 'system'))
);
--> statement-breakpoint
CREATE INDEX "contract_signature_events_request_at_idx" ON "app"."contract_signature_events" USING btree ("tenant_id","organization_id","request_id","at");
--> statement-breakpoint
-- Append-only, with the shared function of 0016 (it names the constraint contract_signature_events_append_only).
CREATE TRIGGER "contract_signature_events_append_only" BEFORE UPDATE OR DELETE ON "app"."contract_signature_events"
FOR EACH ROW EXECUTE FUNCTION "app"."quotation_append_only"();
--> statement-breakpoint
SELECT audit.attach('app.contract_signature_requests');
--> statement-breakpoint
-- The keyed hash of the one-time code never enters the audit trail; the code bookkeeping columns alone make no audit row.
SELECT audit.attach('app.contract_signers', '{code_hash}', '{code_hash,code_sent_at,code_expires_at,code_attempts,updated_at,version}');
--> statement-breakpoint
SELECT audit.attach('app.contract_signature_events');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.contract_signature_requests');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.contract_signers');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.contract_signature_events');
