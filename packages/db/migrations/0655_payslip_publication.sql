-- 0655_payslip_publication (P7 unit F31): publishing payslips to employees. Adds to app.payslips (created by F30 in
-- 0650) the generated PDF, who published it and when, and when and why it was hidden again, and widens the status
-- check to draft, final, published, unpublished. Additive: every existing row is draft or final and passes the new
-- checks. The audit trigger of 0650 keeps redacting gross, deductions and net; the new columns hold no amount.
ALTER TABLE "app"."payslips" ADD COLUMN "document_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD COLUMN "published_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD COLUMN "published_by" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD COLUMN "unpublished_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD COLUMN "unpublish_reason" text;
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD CONSTRAINT "payslips_document_fk" FOREIGN KEY ("tenant_id", "organization_id", "document_id") REFERENCES "app"."documents"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD CONSTRAINT "payslips_published_by_user_fk" FOREIGN KEY ("tenant_id", "published_by") REFERENCES "app"."users"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payslips" DROP CONSTRAINT "payslips_status_check";
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD CONSTRAINT "payslips_status_check" CHECK ("status" in ('draft', 'final', 'published', 'unpublished'));
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD CONSTRAINT "payslips_published_check" CHECK ("status" <> 'published' OR ("published_at" IS NOT NULL AND "published_by" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD CONSTRAINT "payslips_unpublished_check" CHECK ("status" <> 'unpublished' OR ("unpublished_at" IS NOT NULL AND "unpublish_reason" IS NOT NULL));
