-- C31: customer reminder opt-out with its reason, billing contacts, soft removal of a contact (the row stays so
-- leads, opportunities, activities and documents that name it keep reading it), and the website source key that
-- makes LeadIntakeService.intake idempotent.
ALTER TABLE "app"."customers" ADD COLUMN "reminders_opt_out" boolean DEFAULT false NOT NULL;
ALTER TABLE "app"."customers" ADD COLUMN "reminders_opt_out_reason" text;
ALTER TABLE "app"."customers" ADD CONSTRAINT "customers_reminders_opt_out_check" CHECK (NOT "reminders_opt_out" OR btrim(coalesce("reminders_opt_out_reason", '')) <> '');
ALTER TABLE "app"."customer_contacts" ADD COLUMN "receives_billing" boolean DEFAULT false NOT NULL;
ALTER TABLE "app"."customer_contacts" ADD COLUMN "removed_at" timestamp with time zone;
ALTER TABLE "app"."customer_contacts" ADD COLUMN "removed_by" uuid;
ALTER TABLE "app"."customer_contacts" ADD CONSTRAINT "customer_contacts_removed_check" CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));
ALTER TABLE "app"."customer_contacts" ADD CONSTRAINT "customer_contacts_removed_primary_check" CHECK ("removed_at" IS NULL OR NOT "is_primary");
ALTER TABLE "app"."customer_contacts" ADD CONSTRAINT "customer_contacts_removed_by_fk" FOREIGN KEY ("tenant_id","removed_by") REFERENCES "app"."users"("tenant_id","id");
ALTER TABLE "app"."leads" ADD COLUMN "source_key" text;
ALTER TABLE "app"."leads" ADD CONSTRAINT "leads_source_key_check" CHECK ("source_key" IS NULL OR length("source_key") BETWEEN 1 AND 200);
CREATE UNIQUE INDEX "leads_one_source_key_idx" ON "app"."leads" USING btree ("tenant_id","organization_id","source_key") WHERE "source_key" IS NOT NULL;
