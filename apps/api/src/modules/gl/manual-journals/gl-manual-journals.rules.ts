import type {
  ManualJournalDto,
  ManualJournalKind,
  ManualJournalLineDto,
  PostingEventV2,
} from '@bos/contracts';
import type { ManualJournalLineRow, ManualJournalRow } from '@bos/db';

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
        reason: 'A second Management approval replaces the Founder, who prepared this manual journal (AD8)',
      },
      position: 'end',
      reason: 'The Founder prepared this manual journal, of NPR {amountNpr}, above NPR 1,000,000.00',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

export function manualJournalFactsOf(input: ManualJournalFacts): ManualJournalFacts {
  void input;
  throw new Error('not implemented');
}

export function sidesTotal(
  lines: readonly { side: 'debit' | 'credit'; amountNpr: string }[],
): { debitNpr: string; creditNpr: string } {
  void lines;
  throw new Error('not implemented');
}

export function swapSide(side: 'debit' | 'credit'): 'debit' | 'credit' {
  void side;
  throw new Error('not implemented');
}

export function reversalMemo(originalNumber: string, reason: string): string {
  void originalNumber;
  void reason;
  throw new Error('not implemented');
}

export function manualJournalPostingEvent(
  row: ManualJournalRow,
  lines: readonly ManualJournalLineRow[],
): PostingEventV2 {
  void row;
  void lines;
  throw new Error('not implemented');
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
  void row;
  void number;
  void lines;
  throw new Error('not implemented');
}

export function manualJournalDto(
  row: ManualJournalRow,
  extras: {
    preparedByName: string;
    journalId: string | null;
    reversedByManualJournalId: string | null;
  },
): ManualJournalDto {
  void row;
  void extras;
  throw new Error('not implemented');
}

export function manualJournalLineDto(
  row: ManualJournalLineRow,
  extras: {
    account: { id: string; code: string; name: string };
    partyName: string | null;
  },
): ManualJournalLineDto {
  void row;
  void extras;
  throw new Error('not implemented');
}
