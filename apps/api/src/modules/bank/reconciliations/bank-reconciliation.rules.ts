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

export function statementSigned(line: { debit: string; credit: string }): Dec {
  return new Dec(line.credit).minus(line.debit);
}

export function bookSigned(line: { debitNpr: string; amount: string }): Dec {
  const amount = new Dec(line.amount);
  return new Dec(line.debitNpr).gt(0) ? amount : amount.neg();
}

export function reconciliationDifference(input: {
  statementBalance: string;
  bookBalance: string;
  timingStatement: readonly { debit: string; credit: string }[];
  timingBook: readonly { debitNpr: string; amount: string }[];
}): string {
  const timingStatement = input.timingStatement.reduce(
    (total, line) => total.plus(statementSigned(line)),
    new Dec(0),
  );
  const timingBook = input.timingBook.reduce(
    (total, line) => total.plus(bookSigned(line)),
    new Dec(0),
  );

  return new Dec(input.statementBalance)
    .minus(timingStatement)
    .minus(new Dec(input.bookBalance).minus(timingBook))
    .toFixed(2);
}

export function bookLineDto(line: SignedBookLine, matched: boolean): BankReconciliationBookLineDto {
  const signed = bookSigned(line);
  const amount = new Dec(line.amount).toFixed(2);

  return {
    journalLineId: line.journalLineId,
    date: line.date,
    sourceType: line.sourceType,
    sourceNumber: line.sourceNumber,
    memo: line.memo,
    moneyIn: signed.gt(0) ? amount : '0.00',
    moneyOut: signed.lt(0) ? amount : '0.00',
    matched,
  };
}

export function reconciliationDto(
  row: BankReconciliationRow,
  extras: { bankAccountName: string; preparedByName: string; difference: string },
): BankReconciliationDto {
  return {
    id: row.id,
    bankAccountId: row.bankAccountId,
    asOfDate: row.asOfDate,
    statementBalance: row.statementBalance,
    bookBalance: row.bookBalance,
    status: row.status,
    preparedBy: row.preparedBy,
    approvalRequestId: row.approvalRequestId,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    reopenReason: row.reopenReason,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    bankAccountName: extras.bankAccountName,
    difference: extras.difference,
    preparedByName: extras.preparedByName,
  };
}
