-- 0605_employee_payouts (P7 unit F16): employee payouts against People's payment handoffs. Adds the employee
-- payee and the pay/collect direction on payouts, the handoff line on payout_lines, and the employee key on
-- journal_lines (plain uuid since 0520).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD COLUMN "employee_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD COLUMN "direction" text DEFAULT 'pay' NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_direction_check" CHECK ("direction" in ('pay', 'collect') AND ("direction" = 'pay' OR "payee_kind" = 'employee'));
--> statement-breakpoint
ALTER TABLE "app"."payouts" DROP CONSTRAINT "payouts_payee_check";
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_payee_check" CHECK (("payee_kind" = 'vendor') = ("vendor_id" IS NOT NULL) AND ("payee_kind" = 'employee') = ("employee_id" IS NOT NULL) AND ("payee_kind" <> 'vendor' OR "payment_request_id" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "app"."payouts" DROP CONSTRAINT "payouts_payee_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_payee_kind_check" CHECK ("payee_kind" in ('vendor', 'employee'));
--> statement-breakpoint
CREATE INDEX "payouts_tenant_org_employee_idx" ON "app"."payouts" USING btree ("tenant_id","organization_id","employee_id");
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD COLUMN "handoff_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD CONSTRAINT "payout_lines_handoff_fk" FOREIGN KEY ("tenant_id", "organization_id", "handoff_id") REFERENCES "app"."expense_payment_handoffs"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" DROP CONSTRAINT "payout_lines_source_check";
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD CONSTRAINT "payout_lines_source_check" CHECK (("source_kind" = 'payment_request_line') = ("payment_request_line_id" IS NOT NULL) AND ("source_kind" <> 'open_item' OR "open_item_id" IS NOT NULL) AND ("source_kind" = 'people_handoff') = ("handoff_id" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" DROP CONSTRAINT "payout_lines_source_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD CONSTRAINT "payout_lines_source_kind_check" CHECK ("source_kind" in ('payment_request_line', 'open_item', 'advance', 'people_handoff'));
--> statement-breakpoint
CREATE INDEX "payout_lines_tenant_org_handoff_idx" ON "app"."payout_lines" USING btree ("tenant_id","organization_id","handoff_id");
--> statement-breakpoint
ALTER TABLE "app"."journal_lines" ADD CONSTRAINT "journal_lines_employee_fk" FOREIGN KEY ("tenant_id", "organization_id", "employee_id") REFERENCES "app"."employees"("tenant_id", "organization_id", "id");
