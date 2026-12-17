-- 0975_internal_manual_projects: allow standalone manual projects while preserving customer-linked project integrity.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."projects"
  DROP CONSTRAINT "projects_customer_check",
  ADD CONSTRAINT "projects_customer_check" CHECK (
    "customer_party_id" IS NOT NULL OR (
      "origin" = 'manual' AND "sales_order_id" IS NULL
      AND "customer_contact_id" IS NULL AND "quotation_id" IS NULL
    )
  );
