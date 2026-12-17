-- 0420_attendance_devices_imports (P7 unit H17): attendance devices, the dated mapping of device user ids to employees,
-- file import batches (preview, then commit), the append-only raw punch log and the import error queue. The raw log
-- has no audit trigger (it is on AUDIT_ALLOWLIST); the application role may only INSERT and SELECT it, a guard
-- trigger refuses UPDATE always and DELETE unless the owner purge function runs. Names are mirrored in
-- src/schema/attendance.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."attendance_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"serial_no" text NOT NULL,
	"model" text,
	"location" text,
	"transport" text DEFAULT 'file_import' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_import_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_devices_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "attendance_devices_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_devices_tenant_serial_no_unique" UNIQUE("tenant_id", "serial_no"),
	CONSTRAINT "attendance_devices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "attendance_devices_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "attendance_devices_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "attendance_devices_transport_check" CHECK ("transport" in ('file_import', 'push')),
	CONSTRAINT "attendance_devices_status_check" CHECK ("status" in ('active', 'retired')),
	CONSTRAINT "attendance_devices_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120 AND length(btrim("serial_no")) BETWEEN 1 AND 80),
	CONSTRAINT "attendance_devices_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "app"."attendance_device_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"device_id" uuid,
	"device_user_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_device_users_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "attendance_device_users_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_device_users_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "attendance_device_users_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "attendance_device_users_device_fk" FOREIGN KEY ("tenant_id", "organization_id", "device_id") REFERENCES "app"."attendance_devices"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_device_users_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_device_users_created_by_user_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "attendance_device_users_dates_check" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"),
	CONSTRAINT "attendance_device_users_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "app"."attendance_device_users" ADD CONSTRAINT "attendance_device_users_no_overlap" EXCLUDE USING gist ("tenant_id" WITH =, "organization_id" WITH =, (COALESCE("device_id", '00000000-0000-0000-0000-000000000000'::uuid)) WITH =, "device_user_id" WITH =, daterange("effective_from", "effective_to", '[]') WITH &&);
--> statement-breakpoint
CREATE INDEX "attendance_device_users_tenant_org_employee_idx" ON "app"."attendance_device_users" USING btree ("tenant_id", "organization_id", "employee_id");
--> statement-breakpoint
CREATE TABLE "app"."attendance_import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"source" text DEFAULT 'file' NOT NULL,
	"file_name" text,
	"file_sha256" text,
	"format" text NOT NULL,
	"status" text DEFAULT 'previewed' NOT NULL,
	"rows_total" integer DEFAULT 0 NOT NULL,
	"rows_new" integer DEFAULT 0 NOT NULL,
	"rows_duplicate" integer DEFAULT 0 NOT NULL,
	"rows_invalid" integer DEFAULT 0 NOT NULL,
	"rows_digest" text,
	"punch_min" timestamp with time zone,
	"punch_max" timestamp with time zone,
	"rows" jsonb,
	"imported_by" uuid NOT NULL,
	"committed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_import_batches_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "attendance_import_batches_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_import_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "attendance_import_batches_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "attendance_import_batches_device_fk" FOREIGN KEY ("tenant_id", "organization_id", "device_id") REFERENCES "app"."attendance_devices"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_import_batches_imported_by_user_fk" FOREIGN KEY ("tenant_id", "imported_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "attendance_import_batches_source_check" CHECK ("source" in ('file', 'push')),
	CONSTRAINT "attendance_import_batches_status_check" CHECK ("status" in ('previewed', 'committed', 'expired', 'discarded')),
	CONSTRAINT "attendance_import_batches_rows_check" CHECK ("status" = 'previewed' OR "rows" IS NULL),
	CONSTRAINT "attendance_import_batches_committed_check" CHECK (("status" = 'committed') = ("committed_at" IS NOT NULL)),
	CONSTRAINT "attendance_import_batches_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "attendance_import_batches_tenant_org_status_idx" ON "app"."attendance_import_batches" USING btree ("tenant_id", "organization_id", "status", "created_at");
--> statement-breakpoint
CREATE TABLE "app"."raw_attendance_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"device_user_id" text NOT NULL,
	"punched_at" timestamp with time zone NOT NULL,
	"punch_type" text,
	"verify_mode" text,
	"batch_id" uuid NOT NULL,
	"payload_hash" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "raw_attendance_logs_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "raw_attendance_logs_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "raw_attendance_logs_tenant_org_payload_hash_unique" UNIQUE("tenant_id", "organization_id", "payload_hash"),
	CONSTRAINT "raw_attendance_logs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "raw_attendance_logs_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "raw_attendance_logs_device_fk" FOREIGN KEY ("tenant_id", "organization_id", "device_id") REFERENCES "app"."attendance_devices"("tenant_id", "organization_id", "id"),
	CONSTRAINT "raw_attendance_logs_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "batch_id") REFERENCES "app"."attendance_import_batches"("tenant_id", "organization_id", "id")
);
--> statement-breakpoint
CREATE INDEX "raw_attendance_logs_tenant_org_user_punched_idx" ON "app"."raw_attendance_logs" USING btree ("tenant_id", "organization_id", "device_user_id", "punched_at");
--> statement-breakpoint
CREATE INDEX "raw_attendance_logs_tenant_org_batch_idx" ON "app"."raw_attendance_logs" USING btree ("tenant_id", "organization_id", "batch_id");
--> statement-breakpoint
-- The raw log is append-only: an UPDATE is always a coding error, and a DELETE is allowed only while the owner
-- purge function has set the transaction-local flag below.
CREATE FUNCTION "app"."raw_attendance_logs_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $$
BEGIN
	IF TG_OP = 'UPDATE' THEN
		RAISE EXCEPTION 'raw attendance punches cannot be changed'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'raw_attendance_logs_append_only';
	END IF;
	IF TG_OP = 'DELETE' AND current_setting('app.raw_attendance_purge', true) IS DISTINCT FROM 'on' THEN
		RAISE EXCEPTION 'raw attendance punches are deleted only by app.purge_raw_attendance_logs'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'raw_attendance_logs_append_only';
	END IF;
	RETURN OLD;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."raw_attendance_logs_guard"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "raw_attendance_logs_guard" BEFORE UPDATE OR DELETE ON "app"."raw_attendance_logs"
FOR EACH ROW EXECUTE FUNCTION "app"."raw_attendance_logs_guard"();
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "app"."raw_attendance_logs" FROM "bos_app";
--> statement-breakpoint
-- The one way a raw punch is deleted for good: the retention purge, inside the caller's own tenant and entity.
CREATE FUNCTION "app"."purge_raw_attendance_logs"(p_tenant_id uuid, p_organization_id uuid, p_before timestamp with time zone) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
	n integer;
BEGIN
	IF p_tenant_id IS NULL OR p_organization_id IS NULL OR p_before IS NULL THEN
		RAISE EXCEPTION 'purge_raw_attendance_logs needs a tenant, an entity and a cut-off'
			USING ERRCODE = 'null_value_not_allowed';
	END IF;
	-- A missing or cleared setting is NULL here, which is distinct from any argument; a bare ::uuid cast would fail
	-- with 22P02 instead of refusing the caller.
	IF NULLIF(current_setting('bos.tenant_id', true), '')::uuid IS DISTINCT FROM p_tenant_id
		OR NULLIF(current_setting('bos.organization_id', true), '')::uuid IS DISTINCT FROM p_organization_id THEN
		RAISE EXCEPTION 'purge_raw_attendance_logs may only purge the transaction''s own tenant and entity'
			USING ERRCODE = 'insufficient_privilege';
	END IF;
	PERFORM set_config('app.raw_attendance_purge', 'on', true);
	DELETE FROM "app"."raw_attendance_logs" WHERE "tenant_id" = p_tenant_id AND "organization_id" = p_organization_id AND "punched_at" < p_before;
	GET DIAGNOSTICS n = ROW_COUNT;
	PERFORM set_config('app.raw_attendance_purge', 'off', true);
	RETURN n;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "app"."purge_raw_attendance_logs"(uuid, uuid, timestamp with time zone) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "app"."purge_raw_attendance_logs"(uuid, uuid, timestamp with time zone) TO "bos_app";
--> statement-breakpoint
CREATE TABLE "app"."attendance_import_errors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"raw_line" text NOT NULL,
	"error_code" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution_note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_import_errors_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "attendance_import_errors_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_import_errors_tenant_org_batch_line_unique" UNIQUE("tenant_id", "organization_id", "batch_id", "line_no"),
	CONSTRAINT "attendance_import_errors_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "attendance_import_errors_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "attendance_import_errors_batch_fk" FOREIGN KEY ("tenant_id", "organization_id", "batch_id") REFERENCES "app"."attendance_import_batches"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_import_errors_resolved_by_user_fk" FOREIGN KEY ("tenant_id", "resolved_by") REFERENCES "app"."users"("tenant_id", "id"),
	CONSTRAINT "attendance_import_errors_error_code_check" CHECK ("error_code" in ('bad_timestamp', 'future_time', 'unknown_device', 'bad_format')),
	CONSTRAINT "attendance_import_errors_status_check" CHECK ("status" in ('open', 'resolved', 'ignored')),
	CONSTRAINT "attendance_import_errors_resolved_check" CHECK (("status" = 'open') = ("resolved_by" IS NULL)),
	CONSTRAINT "attendance_import_errors_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "attendance_import_errors_tenant_org_status_idx" ON "app"."attendance_import_errors" USING btree ("tenant_id", "organization_id", "status");
--> statement-breakpoint
SELECT audit.attach('app.attendance_devices', '{}', ARRAY['last_import_at', 'last_seen_at']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.attendance_devices');
--> statement-breakpoint
SELECT audit.attach('app.attendance_device_users');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.attendance_device_users');
--> statement-breakpoint
SELECT audit.attach('app.attendance_import_batches', ARRAY['rows']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.attendance_import_batches');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.raw_attendance_logs');
--> statement-breakpoint
SELECT audit.attach('app.attendance_import_errors');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.attendance_import_errors');
