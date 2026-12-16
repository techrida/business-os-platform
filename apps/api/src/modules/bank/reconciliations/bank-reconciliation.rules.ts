import type { BankReconciliationBookLineDto, BankReconciliationDto } from '@bos/contracts';
import type { bankReconciliations } from '@bos/db';
import { Dec } from '@bos/money-rules';

/** Copy of BANK_RECONCILIATION_WORKFLOW_SPEC in tools/seed-zitadel/src/workflow-specs.ts. */
export const BANK_RECONCILIATION_WORKFLOW_SPEC: unknown = {
  documentType: 'bank_reconciliation',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance approves a bank reconciliation another person prepared',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

export interface SignedStatementLine {
  id: string;
  txnDate: string;
  debit: string;
  credit: string;
  reference: string | null;
  description: string;
  matchState: 'unmatched' | 'matched' | 'excluded';
}

export interface SignedBookLine {
  journalLineId: string;
  date: string;
  debitNpr: string;
  amount: string;
  sourceType: string;
  sourceNumber: string | null;
  memo: string | null;
}

export interface BankReconciliationSnapshot {
  statementBalance: string;
  bookBalance: string;
  difference: string;
  startDate: string | null;
  groups: { id: string; statementLineIds: string[]; journalLineIds: string[] }[];
  timingStatementLineIds: string[];
  timingJournalLineIds: string[];
  approvedBy: string;
}

export type BankReconciliationRow = typeof bankReconciliations.$inferSelect;

export function statementSigned(_line: { debit: string; credit: string }): Dec {
  throw new Error('not implemented');
}

export function bookSigned(_line: { debitNpr: string; amount: string }): Dec {
  throw new Error('not implemented');
}

export function reconciliationDifference(_input: {
  statementBalance: string;
  bookBalance: string;
  timingStatement: readonly { debit: string; credit: string }[];
  timingBook: readonly { debitNpr: string; amount: string }[];
}): string {
  throw new Error('not implemented');
}

export function bookLineDto(
  _line: SignedBookLine,
  _matched: boolean,
): BankReconciliationBookLineDto {
  throw new Error('not implemented');
}

export function reconciliationDto(
  _row: BankReconciliationRow,
  _extras: { bankAccountName: string; preparedByName: string; difference: string },
): BankReconciliationDto {
  throw new Error('not implemented');
}
