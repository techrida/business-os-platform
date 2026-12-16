// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { BankReconciliationDetailDto } from '@bos/contracts';
import { click, mountForm } from '@/test/form-interactions';

import { MatchBoard } from './match-board';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../../../reconciliations/actions', () => ({
  excludeStatementLineAction: vi.fn(),
  matchReconciliationAction: vi.fn(),
  unmatchReconciliationAction: vi.fn(),
}));

const RECONCILIATION_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const STATEMENT_IDS = [
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
];
const BOOK_IDS = ['55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666'];

function reconciliation(): BankReconciliationDetailDto {
  return {
    id: RECONCILIATION_ID,
    bankAccountId: ACCOUNT_ID,
    asOfDate: '2026-08-31',
    statementBalance: '1800.00',
    bookBalance: '1800.00',
    status: 'in_progress',
    preparedBy: '77777777-7777-4777-8777-777777777777',
    approvalRequestId: null,
    approvedAt: null,
    reopenReason: null,
    version: 1,
    createdAt: '2026-08-31T10:00:00.000Z',
    updatedAt: '2026-08-31T10:00:00.000Z',
    bankAccountName: 'Main account',
    difference: '0.00',
    preparedByName: 'Finance user',
    statementLines: STATEMENT_IDS.map((id, index) => ({
      id,
      statementId: '88888888-8888-4888-8888-888888888888',
      bankAccountId: ACCOUNT_ID,
      lineNo: index + 1,
      txnDate: '2026-08-31',
      valueDate: null,
      description: index === 0 ? 'Statement one thousand' : 'Statement three hundred',
      reference: null,
      debit: '0.00',
      credit: index === 0 ? '1000.00' : '300.00',
      balance: null,
      dedupeHash: `hash-${index}`,
      matchState: 'unmatched',
      excludedReason: null,
      createdAt: '2026-08-31T10:00:00.000Z',
      updatedAt: '2026-08-31T10:00:00.000Z',
    })),
    bookLines: BOOK_IDS.map((journalLineId, index) => ({
      journalLineId,
      date: '2026-08-31',
      sourceType: 'manual_journal',
      sourceNumber: `JRN-${index + 1}`,
      memo: null,
      moneyIn: index === 0 ? '1000.00' : '500.00',
      moneyOut: '0.00',
      matched: false,
    })),
    groups: [],
    suggestions: [],
  };
}

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

it('enables Match only for equal totals and hides edits when read only', async () => {
  const rec = reconciliation();
  mounted = await mountForm(<MatchBoard rec={rec} canEdit idempotencyKey="idempotency-key" />);
  const checkboxes = () =>
    Array.from(mounted!.container.querySelectorAll<HTMLElement>('[role="checkbox"]'));
  const matchButton = () =>
    Array.from(mounted!.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === 'Match',
    );

  await click(checkboxes()[0] ?? null);
  await click(checkboxes()[2] ?? null);
  expect(matchButton()?.disabled).toBe(false);
  expect(mounted.container.textContent).toContain('Selected: statement 1,000.00 · book 1,000.00');

  await click(checkboxes()[0] ?? null);
  await click(checkboxes()[2] ?? null);
  await click(checkboxes()[1] ?? null);
  await click(checkboxes()[3] ?? null);
  expect(matchButton()?.disabled).toBe(true);

  await mounted.unmount();
  const readOnly = reconciliation();
  readOnly.statementLines[0] = { ...readOnly.statementLines[0]!, matchState: 'matched' };
  readOnly.bookLines[0] = { ...readOnly.bookLines[0]!, matched: true };
  readOnly.groups = [
    {
      id: '99999999-9999-4999-8999-999999999999',
      statementLineIds: [STATEMENT_IDS[0]!],
      journalLineIds: [BOOK_IDS[0]!],
    },
  ];
  mounted = await mountForm(
    <MatchBoard rec={readOnly} canEdit={false} idempotencyKey="idempotency-key" />,
  );
  expect(mounted.container.querySelector('[role="checkbox"]')).toBeNull();
  const buttons = Array.from(mounted.container.querySelectorAll('button')).map((button) =>
    button.textContent?.trim(),
  );
  expect(buttons).not.toContain('Match');
  expect(buttons).not.toContain('Unmatch');
});
