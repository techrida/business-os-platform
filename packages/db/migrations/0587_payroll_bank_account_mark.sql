-- P7 unit F17 (plan ruling 29): a bank account salary is paid from is marked "payroll account". Only a holder of
-- payroll.payout.read sets the mark (checked by the API); its book, statements and reconciliation need that permission.
ALTER TABLE "app"."company_bank_accounts" ADD COLUMN "is_payroll_account" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."company_bank_accounts" ADD COLUMN "payroll_marked_by" uuid;
--> statement-breakpoint
ALTER TABLE "app"."company_bank_accounts" ADD COLUMN "payroll_marked_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app"."company_bank_accounts" ADD CONSTRAINT "company_bank_accounts_payroll_marked_by_user_fk" FOREIGN KEY ("tenant_id", "payroll_marked_by") REFERENCES "app"."users"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "app"."company_bank_accounts" ADD CONSTRAINT "company_bank_accounts_payroll_mark_check" CHECK (("payroll_marked_by" IS NULL) = ("payroll_marked_at" IS NULL));
