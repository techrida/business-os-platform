// Value lists of the ledger core tables (P7 unit F03). The same lists are in packages/db/src/schema/gl.ts,
// because @bos/db does not depend on @bos/contracts. apps/api modules/ledger/gl-enums.test.ts compares them.
import { z } from 'zod';

export const GL_ACCOUNT_STATUSES = ['active', 'retired'] as const;
export const GlAccountStatusSchema = z.enum(GL_ACCOUNT_STATUSES);
export type GlAccountStatus = z.infer<typeof GlAccountStatusSchema>;

export const CASH_FLOW_TAGS = ['operating', 'investing', 'financing', 'cash'] as const;
export const CashFlowTagSchema = z.enum(CASH_FLOW_TAGS);
export type CashFlowTag = z.infer<typeof CashFlowTagSchema>;

export const JOURNAL_TYPES = [
  'system',
  'manual',
  'opening',
  'reversal',
  'revaluation',
  'depreciation',
  'payroll',
  'closing',
] as const;
export const JournalTypeSchema = z.enum(JOURNAL_TYPES);
export type JournalType = z.infer<typeof JournalTypeSchema>;
