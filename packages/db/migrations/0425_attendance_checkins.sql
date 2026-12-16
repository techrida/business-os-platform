-- 0425_attendance_checkins (P7 unit H18): consent records and web check-ins. The server time is the time that counts.
-- Coordinates are redacted from the audit trail. A check-in's selfie is a documents-kernel row with owner type
-- attendance_checkin. Names are mirrored in src/schema/attendance-checkins.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "app"."attendance_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"consent_version" integer NOT NULL,
	"text_sha256" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_consents_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "attendance_consents_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_consents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "attendance_consents_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "attendance_consents_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_consents_withdrawn_check" CHECK ("withdrawn_at" IS NULL OR "withdrawn_at" >= "accepted_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_consents_one_live_per_employee" ON "app"."attendance_consents" USING btree ("tenant_id", "organization_id", "employee_id") WHERE "withdrawn_at" IS NULL;
--> statement-breakpoint
CREATE TABLE "app"."attendance_checkins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"server_time" timestamp with time zone DEFAULT now() NOT NULL,
	"work_date" date NOT NULL,
	"client_time" timestamp with time zone,
	"latitude" numeric(9, 6),
	"longitude" numeric(9, 6),
	"accuracy_m" numeric(8, 2),
	"location_status" text NOT NULL,
	"photo_document_id" uuid,
	"photo_status" text NOT NULL,
	"work_mode" text NOT NULL,
	"consent_id" uuid NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_checkins_tenant_id_unique" UNIQUE("tenant_id", "id"),
	CONSTRAINT "attendance_checkins_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_checkins_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),
	CONSTRAINT "attendance_checkins_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),
	CONSTRAINT "attendance_checkins_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_checkins_consent_fk" FOREIGN KEY ("tenant_id", "organization_id", "consent_id") REFERENCES "app"."attendance_consents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_checkins_photo_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "photo_document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id"),
	CONSTRAINT "attendance_checkins_direction_check" CHECK ("direction" in ('in', 'out')),
	CONSTRAINT "attendance_checkins_location_status_check" CHECK ("location_status" in ('captured', 'denied', 'unavailable', 'not_collected', 'purged')),
	CONSTRAINT "attendance_checkins_photo_status_check" CHECK ("photo_status" in ('pending', 'clean', 'missing', 'infected', 'not_collected', 'purged')),
	CONSTRAINT "attendance_checkins_work_mode_check" CHECK ("work_mode" in ('remote', 'field', 'office')),
	CONSTRAINT "attendance_checkins_location_check" CHECK (("location_status" = 'captured') = ("latitude" IS NOT NULL) AND ("latitude" IS NULL) = ("longitude" IS NULL) AND ("latitude" IS NOT NULL OR "accuracy_m" IS NULL)),
	CONSTRAINT "attendance_checkins_coordinates_check" CHECK (("latitude" IS NULL OR "latitude" BETWEEN -90 AND 90) AND ("longitude" IS NULL OR "longitude" BETWEEN -180 AND 180))
);
--> statement-breakpoint
CREATE INDEX "attendance_checkins_tenant_org_employee_date_idx" ON "app"."attendance_checkins" USING btree ("tenant_id", "organization_id", "employee_id", "work_date");
--> statement-breakpoint
SELECT audit.attach('app.attendance_consents');
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.attendance_consents');
--> statement-breakpoint
SELECT audit.attach('app.attendance_checkins', ARRAY['latitude', 'longitude']);
--> statement-breakpoint
SELECT app.enable_tenant_rls('app.attendance_checkins');
