import type {
  ManualJournalDto,
  ManualJournalKind,
  ManualJournalLineDto,
  PostingEventV2,
} from '@bos/contracts';
import type { ManualJournalLineRow, ManualJournalRow } from '@bos/db';
import { Dec } from '@bos/money-rules';

export interface ManualJournalFacts extends Record<string, unknown> {
  amountNpr: string;
  kind: ManualJournalKind;
  requesterIsFounder: boolean;
}

/** Copy of GL_MANUAL_JOURNAL_WORKFLOW_SPEC in the seed; parity tests pin the migration and API copies. */
export const GL_MANUAL_JOURNAL_WORKFLOW_SPEC: unknown = {
  documentType: 'gl_manual_journal',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Base route: Finance approves every manual journal',
    },
  ],
  rules: [
    {
      id: 'management',
      when: { field: 'amountNpr', op: 'gt', value: '100000.00' },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because the manual journal exceeds NPR 100,000.00',
      },
      position: 'end',
      reason: 'Manual journal of NPR {amountNpr} is above NPR 100,000.00',
    },
    {
      id: 'founder',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the manual journal exceeds NPR 1,000,000.00',
      },
      position: 'end',
      reason: 'Manual journal of NPR {amountNpr} is above NPR 1,000,000.00',
    },
    {
      id: 'management_second',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management_second',
        kind: 'role',
        role: 'management',
        reason:
          'A second Management approval replaces the Founder, who prepared this manual journal (AD8)',
      },
      position: 'end',
      reason:
        'The Founder prepared this manual journal, of NPR {amountNpr}, above NPR 1,000,000.00',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

export function manualJournalFactsOf(input: ManualJournalFacts): ManualJournalFacts {
  return {
    amountNpr: input.amountNpr,
    kind: input.kind,
    requesterIsFounder: input.requesterIsFounder,
  };
}

export function sidesTotal(lines: readonly { side: 'debit' | 'credit'; amountNpr: string }[]): {
  debitNpr: string;
  creditNpr: string;
} {
  const debit = lines
    .filter((line) => line.side === 'debit')
    .reduce((total, line) => total.plus(line.amountNpr), new Dec(0));
  const credit = lines
    .filter((line) => line.side === 'credit')
    .reduce((total, line) => total.plus(line.amountNpr), new Dec(0));
  return { debitNpr: debit.toFixed(2), creditNpr: credit.toFixed(2) };
}

export function swapSide(side: 'debit' | 'credit'): 'debit' | 'credit' {
  return side === 'debit' ? 'credit' : 'debit';
}

export function reversalMemo(originalNumber: string, reason: string): string {
  const memo = `Reversal of ${originalNumber}: ${reason.trim()}`;
  return memo.length <= 500 ? memo : `${memo.slice(0, 499)}…`;
}

export function manualJournalPostingEvent(
  row: ManualJournalRow,
  lines: readonly ManualJournalLineRow[],
): PostingEventV2 {
  const ordered = [...lines].sort((a, b) => a.lineNo - b.lineNo);
  const first = ordered[0];
  if (first === undefined) throw new Error('A manual journal needs at least one line to post');

  const customer = ordered.find((line) => line.customerPartyId !== null);
  const vendor = ordered.find((line) => line.vendorPartyId !== null);
  const party = customer?.customerPartyId
    ? { kind: 'customer' as const, id: customer.customerPartyId }
    : vendor?.vendorPartyId
      ? { kind: 'vendor' as const, id: vendor.vendorPartyId }
      : undefined;

  const components = ordered.map((line) => {
    const dims = {
      ...(line.projectId === null ? {} : { projectId: line.projectId }),
      ...(line.costCenterId === null ? {} : { costCenterId: line.costCenterId }),
      ...(line.departmentId === null ? {} : { departmentId: line.departmentId }),
    };
    return {
      key: line.side === 'debit' ? 'debit_line' : 'credit_line',
      amount: line.amount,
      amountNpr: line.amountNpr,
      link: { ownerType: 'gl_account', ownerId: line.glAccountId },
      ...(Object.keys(dims).length === 0 ? {} : { dims }),
      ...(line.memo === null ? {} : { memo: line.memo }),
    };
  });

  return {
    eventType: 'finance.manual_journal.posted',
    sourceType: 'manual_journal',
    sourceId: row.id,
    accountingDate: row.accountingDate,
    documentDate: row.accountingDate,
    ...(row.number === null ? {} : { documentNumber: row.number }),
    currency: first.currency as PostingEventV2['currency'],
    fxRate: first.currency === 'NPR' ? '1' : first.fxRate,
    fxSource: first.currency === 'NPR' ? null : 'manual_journal',
    fxDate: first.currency === 'NPR' ? null : row.accountingDate,
    ...(party === undefined ? {} : { party }),
    components,
  };
}

export function manualJournalSnapshot(
  row: ManualJournalRow,
  number: string,
  lines: readonly (ManualJournalLineRow & {
    accountCode: string;
    accountName: string;
    partyName: string | null;
  })[],
): Record<string, unknown> {
  const ordered = [...lines].sort((a, b) => a.lineNo - b.lineNo);
  const { debitNpr } = sidesTotal(ordered);
  return {
    number,
    kind: row.kind,
    accountingDate: row.accountingDate,
    memo: row.memo,
    totalNpr: debitNpr,
    reversesManualJournalId: row.reversesManualJournalId,
    lines: ordered.map((line) => ({
      lineNo: line.lineNo,
      accountCode: line.accountCode,
      accountName: line.accountName,
      side: line.side,
      currency: line.currency,
      amount: line.amount,
      fxRate: line.fxRate,
      amountNpr: line.amountNpr,
      partyName: line.partyName,
      memo: line.memo,
    })),
  };
}

export function manualJournalDto(
  row: ManualJournalRow,
  extras: {
    preparedByName: string;
    journalId: string | null;
    reversedByManualJournalId: string | null;
  },
): ManualJournalDto {
  return {
    id: row.id,
    number: row.number,
    seq: row.seq,
    fiscalYear: row.fiscalYear,
    kind: row.kind,
    accountingDate: row.accountingDate,
    memo: row.memo,
    status: row.status,
    reversesManualJournalId: row.reversesManualJournalId,
    autoReverseOn: row.autoReverseOn,
    approvalRequestId: row.approvalRequestId,
    preparedBy: row.preparedBy,
    totalNpr: row.totalNpr,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    postedAt: row.postedAt?.toISOString() ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    preparedByName: extras.preparedByName,
    journalId: extras.journalId,
    reversedByManualJournalId: extras.reversedByManualJournalId,
  };
}

export function manualJournalLineDto(
  row: ManualJournalLineRow,
  extras: {
    account: { id: string; code: string; name: string };
    partyName: string | null;
  },
): ManualJournalLineDto {
  return {
    id: row.id,
    manualJournalId: row.manualJournalId,
    lineNo: row.lineNo,
    glAccountId: row.glAccountId,
    side: row.side,
    currency: row.currency as ManualJournalLineDto['currency'],
    amount: row.amount,
    fxRate: row.fxRate,
    amountNpr: row.amountNpr,
    customerPartyId: row.customerPartyId,
    customerPartyKind: row.customerPartyKind,
    vendorPartyId: row.vendorPartyId,
    vendorPartyKind: row.vendorPartyKind,
    projectId: row.projectId,
    costCenterId: row.costCenterId,
    departmentId: row.departmentId,
    memo: row.memo,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    account: extras.account,
    partyName: extras.partyName,
  };
}
