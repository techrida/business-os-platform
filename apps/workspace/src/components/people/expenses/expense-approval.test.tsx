import type { ExpenseClaimListItemDto, ExpenseHandoffDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ExpenseDesk } from './expense-desk';
import { HandoffList } from './handoff-list';

const EMPLOYEE = {
  id: '00000000-0000-4000-8000-0000000000e1',
  employeeNo: 'D-001',
  displayName: 'Anita Break',
  userId: '00000000-0000-4000-8000-0000000000a1',
};
const CLAIM = '00000000-0000-4000-8000-0000000000c1';
const handoff = (over: Partial<ExpenseHandoffDto> = {}): ExpenseHandoffDto => ({
  id: '00000000-0000-4000-8000-0000000000h1',
  kind: 'expense_reimbursement',
  sourceType: 'expense_claim',
  sourceId: CLAIM,
  employeeId: EMPLOYEE.id,
  direction: 'pay_employee',
  amountNpr: '1500.00',
  status: 'open',
  financeRefId: null,
  financeReference: null,
  pickedAt: null,
  doneAt: null,
  cancelledAt: null,
  reopenCount: 0,
  reopenReason: null,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
  employee: EMPLOYEE,
  sourceNumber: 'EXP-0001',
  ...over,
});
const claim: ExpenseClaimListItemDto = {
  id: CLAIM,
  number: 'EXP-0001',
  employee: EMPLOYEE,
  purpose: 'Client visit',
  totalNpr: '1500.00',
  payableNpr: '1500.00',
  status: 'submitted',
  overPolicy: false,
  submittedAt: '2026-12-07T06:00:00.000Z',
  version: 2,
};
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('Expense approval desk', () => {
  it('G1 shows handoff kind, employee, amount, status and picker', () => {
    const html = renderToStaticMarkup(
      <HandoffList
        handoffs={[
          handoff({ status: 'picked', financeRefId: '00000000-0000-4000-8000-0000000000f1' }),
          handoff({
            id: '00000000-0000-4000-8000-0000000000h2',
            sourceNumber: 'EXP-0002',
            reopenCount: 1,
          }),
        ]}
      />,
    );
    const text = visible(html);
    expect(text).toContain('Expense reimbursement');
    expect(text).toContain('Anita Break');
    expect(text).toContain('NPR 1,500.00');
    expect(text).toContain('Being paid');
    expect(text).toContain('Finance');
    expect(text).toContain('Waiting for Finance · reopened 1×');
    expect(html).toContain(`href="/expenses/claims/${CLAIM}"`);

    expect(visible(renderToStaticMarkup(<HandoffList handoffs={[]} />))).toContain(
      'No payment handoffs',
    );
  });

  it('G2 switches between claims and handoffs with view-specific status options', () => {
    const claims = renderToStaticMarkup(
      <ExpenseDesk view="claims" status={null} claims={[claim]} handoffs={null} />,
    );
    const claimText = visible(claims);
    expect(claimText).toContain('Claims');
    expect(claimText).toContain('Employee');
    expect(claimText).toContain('Submitted');
    expect(claims).toContain('aria-current="page"');
    expect(claims).toContain('name="view" value="claims"');

    const handoffs = renderToStaticMarkup(
      <ExpenseDesk view="handoffs" status="open" claims={null} handoffs={[handoff()]} />,
    );
    const handoffText = visible(handoffs);
    expect(handoffText).toContain('Payment handoffs');
    expect(handoffText).toContain('Waiting for Finance');
    expect(handoffs).toContain('name="view" value="handoffs"');
  });
});
