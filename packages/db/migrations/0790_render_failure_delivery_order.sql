-- 0790_render_failure_delivery_order: the delivery note render (P7 unit S29) records its failed tries in
-- document_render_failures like the invoice and purchase order renders. Widens the owner type CHECK of 0115 by one value.
-- Additive: every existing row keeps a value the new CHECK accepts.
ALTER TABLE "app"."document_render_failures" DROP CONSTRAINT "document_render_failures_owner_type_check";
--> statement-breakpoint
ALTER TABLE "app"."document_render_failures" ADD CONSTRAINT "document_render_failures_owner_type_check" CHECK ("owner_type" IN ('invoice', 'purchase_order_version', 'delivery_order'));
