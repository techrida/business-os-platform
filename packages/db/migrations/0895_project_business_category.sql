-- C29 (P7): optional business category of a project (US-207). NULL for every existing project; the four
-- project types stay as they are (projects_type_check, 0224).
ALTER TABLE "app"."projects" ADD COLUMN "business_category" text;
--> statement-breakpoint
ALTER TABLE "app"."projects" ADD CONSTRAINT "projects_business_category_check" CHECK ("business_category" in ('custom_software', 'website', 'mobile_app', 'erp', 'ai_automation', 'consulting', 'support_amc', 'hardware_supply'));
