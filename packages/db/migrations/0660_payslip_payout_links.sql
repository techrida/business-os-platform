-- 0660_payslip_payout_links (P7 unit F32): salary payouts. A payout line can pay one payslip; a payout knows the
-- payroll run it pays (used by the audit filter, the proof owner and the supersede guard); a payslip points at the
-- payout that paid it.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD COLUMN "payslip_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD CONSTRAINT "payout_lines_payslip_fk" FOREIGN KEY ("tenant_id", "organization_id", "payslip_id") REFERENCES "app"."payslips"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" DROP CONSTRAINT "payout_lines_source_check";
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD CONSTRAINT "payout_lines_source_check" CHECK (("source_kind" = 'payment_request_line') = ("payment_request_line_id" IS NOT NULL) AND ("source_kind" <> 'open_item' OR "open_item_id" IS NOT NULL) AND ("source_kind" = 'people_handoff') = ("handoff_id" IS NOT NULL) AND ("source_kind" = 'tax_liability') = ("tax_payment_id" IS NOT NULL) AND ("source_kind" = 'payslip') = ("payslip_id" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" DROP CONSTRAINT "payout_lines_source_kind_check";
--> statement-breakpoint
ALTER TABLE "app"."payout_lines" ADD CONSTRAINT "payout_lines_source_kind_check" CHECK ("source_kind" in ('payment_request_line', 'open_item', 'advance', 'people_handoff', 'tax_liability', 'payslip'));
--> statement-breakpoint
CREATE INDEX "payout_lines_tenant_org_payslip_idx" ON "app"."payout_lines" USING btree ("tenant_id","organization_id","payslip_id");
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD COLUMN "payroll_run_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_payroll_run_fk" FOREIGN KEY ("tenant_id", "organization_id", "payroll_run_id") REFERENCES "app"."payroll_runs"("tenant_id", "organization_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."payouts" ADD CONSTRAINT "payouts_payroll_run_check" CHECK ("payroll_run_id" IS NULL OR ("payee_kind" = 'employee' AND "direction" = 'pay'));
--> statement-breakpoint
CREATE INDEX "payouts_tenant_org_payroll_run_idx" ON "app"."payouts" USING btree ("tenant_id","organization_id","payroll_run_id");
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD COLUMN "paid_payout_id" uuid;
--> statement-breakpoint
ALTER TABLE "app"."payslips" ADD CONSTRAINT "payslips_paid_payout_fk" FOREIGN KEY ("tenant_id", "organization_id", "paid_payout_id") REFERENCES "app"."payouts"("tenant_id", "organization_id", "id");
