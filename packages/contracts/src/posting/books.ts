// Value lists of the period, books and sign-off tables (P7 unit F01, migration 0350), and the two account lists
// account-roles.ts needs. The same lists are in packages/db/src/schema/gl-periods.ts and gl-books.ts, because
// @bos/db does not depend on @bos/contracts; apps/api modules/ledger/posting-enums.test.ts compares them.
import { z } from 'zod';

export const FISCAL_YEAR_STATUSES = ['open', 'closed'] as const;
export const FiscalYearStatusSchema = z.enum(FISCAL_YEAR_STATUSES);
export type FiscalYearStatus = z.infer<typeof FiscalYearStatusSchema>;

export const FISCAL_PERIOD_STATUSES = ['open', 'soft_closed', 'hard_closed'] as const;
export const FiscalPeriodStatusSchema = z.enum(FISCAL_PERIOD_STATUSES);
export type FiscalPeriodStatus = z.infer<typeof FiscalPeriodStatusSchema>;

export const GL_BOOKS_STATES = ['setup', 'trial', 'live'] as const;
export const GlBooksStateSchema = z.enum(GL_BOOKS_STATES);
export type GlBooksState = z.infer<typeof GlBooksStateSchema>;

export const LATE_DATE_POLICIES = ['refuse', 'first_open_period'] as const;
export const LateDatePolicySchema = z.enum(LATE_DATE_POLICIES);
export type LateDatePolicy = z.infer<typeof LateDatePolicySchema>;

export const ADVISER_SIGNOFF_AREAS = [
  'chart',
  'posting_rules',
  'vat',
  'tds',
  'fx',
  'depreciation',
  'payroll',
  'statements',
  'opening_balances',
] as const;
export const AdviserSignoffAreaSchema = z.enum(ADVISER_SIGNOFF_AREAS);
export type AdviserSignoffArea = z.infer<typeof AdviserSignoffAreaSchema>;

export const GL_ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
export const GlAccountTypeSchema = z.enum(GL_ACCOUNT_TYPES);
export type GlAccountType = z.infer<typeof GlAccountTypeSchema>;

export const GL_SIDES = ['debit', 'credit'] as const;
export const GlSideSchema = z.enum(GL_SIDES);
export type GlSide = z.infer<typeof GlSideSchema>;
