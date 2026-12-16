// @vitest-environment jsdom
import type { AdvanceOutstandingDto, TravelAdvanceDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/app/(app)/expenses/advances/actions', () => ({
  cancelAdvanceAction: vi.fn(),
  requestRefundAction: vi.fn(),
  sendToRecoveryAction: vi.fn(),
  settleWithClaimAction: vi.fn(),
  writeOffAction: vi.fn(),
  saveAdvanceDraftAction: vi.fn(),
  submitAdvanceAction: vi.fn(),
}));
vi.mock('@/app/(app)/expenses/actions', () => ({ linkAdvanceAction: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { AdvanceActions } = await import('./advance-actions');
const { AdvanceAging } = await import('./advance-aging');
const { AdvanceForm } = await import('./advance-form');
const { AdvanceLedger } = await import('./advance-ledger');

const employee = {
  id: '00000000-0000-4000-8000-0000000000e1',
  employeeNo: 'D-001',
  displayName: 'Anita Break',
  userId: '00000000-0000-4000-8000-0000000000a1',
};
const advance: TravelAdvanceDto = {
  id: '00000000-0000-4000-8000-0000000000a1',
  number: 'ADV-0001',
  employeeId: employee.id,
  purpose: 'Client visit',
  destination: 'Pokhara',
  tripStart: '2026-12-14',
  tripEnd: '2026-12-16',
  currency: 'NPR',
  amount: '5000.00',
  fxRate: '1.000000',
  fxRateDate: '2026-12-07',
  fxRateSource: 'NPR',
  amountNpr: '5000.00',
  costCenterId: '00000000-0000-4000-8000-0000000000cc',
  projectId: null,
  settlementDueDate: '2027-01-15',
  overPolicy: false,
  status: 'disbursed',
  approvalRequestId: null,
  filedBy: employee.userId,
  submittedAt: null,
  approvedAt: null,
  disbursedAt: '2026-12-07T06:00:00.000Z',
  settledAt: null,
  version: 3,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
  employee,
  outstandingNpr: '2000.00',
  overdue: true,
  entries: [
    {
      id: '00000000-0000-4000-8000-0000000000b1',
      advanceId: '00000000-0000-4000-8000-0000000000a1',
      entryKind: 'disbursed',
      amountNpr: '5000.00',
      sourceType: 'expense_payment_handoff',
      sourceId: '00000000-0000-4000-8000-0000000000b2',
      entryDate: '2026-12-07',
      note: null,
      createdBy: employee.userId,
      createdAt: '2026-12-07T06:00:00.000Z',
    },
    {
      id: '00000000-0000-4000-8000-0000000000b3',
      advanceId: '00000000-0000-4000-8000-0000000000a1',
      entryKind: 'claim_applied',
      amountNpr: '-3000.00',
      sourceType: 'expense_claim',
      sourceId: '00000000-0000-4000-8000-0000000000b4',
      entryDate: '2026-12-20',
      note: null,
      createdBy: employee.userId,
      createdAt: '2026-12-20T06:00:00.000Z',
    },
  ],
  claims: [],
  openHandoffKinds: [],
  writeOffEnabled: false,
};
const report: AdvanceOutstandingDto = {
  asOf: '2027-02-05',
  totalNpr: '4000.00',
  buckets: [
    { bucket: 'current', amountNpr: '0.00' },
    { bucket: '1-15', amountNpr: '0.00' },
    { bucket: '16-30', amountNpr: '4000.00' },
    { bucket: '31-60', amountNpr: '0.00' },
    { bucket: '61-90', amountNpr: '0.00' },
    { bucket: '90+', amountNpr: '0.00' },
  ],
  rows: [1, 2].map((n) => ({
    advanceId: `00000000-0000-4000-8000-0000000000a${n}`,
    number: `ADV-000${n}`,
    employee,
    outstandingNpr: '2000.00',
    settlementDueDate: '2027-01-15',
    daysOverdue: 21,
    bucket: '16-30',
  })),
};

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('travel advance components', () => {
  it('G1 shows ledger movements, outstanding and all six aging buckets', () => {
    const ledger = visible(
      renderToStaticMarkup(<AdvanceLedger entries={advance.entries} outstandingNpr="2000.00" />),
    );
    expect(ledger).toContain('Paid out');
    expect(ledger).toContain('Claim applied');
    expect(ledger).toContain('Outstanding');
    expect(ledger).toContain('2,000.00');

    const aging = renderToStaticMarkup(<AdvanceAging report={report} />);
    const text = visible(aging);
    expect(text).toContain('Not due');
    expect(text).toContain('1 to 15 days');
    expect(text).toContain('16 to 30 days');
    expect(text).toContain('31 to 60 days');
    expect(text).toContain('61 to 90 days');
    expect(text).toContain('Over 90 days');
    expect(aging).toContain('href="/expenses/advances/00000000-0000-4000-8000-0000000000a1"');
    expect(aging).toContain('href="/expenses/advances/00000000-0000-4000-8000-0000000000a2"');
  });

  it('G2 blocks a new request without settlement days and explains the configured period', () => {
    const blocked = visible(
      renderToStaticMarkup(
        <AdvanceForm
          advance={null}
          costCenters={[]}
          projects={[]}
          today="2026-12-07"
          settlementDays={null}
        />,
      ),
    );
    expect(blocked).toContain(
      'Advances are not set up yet. Ask Finance to set the settlement period.',
    );
    expect(blocked).not.toContain('Submit');
    const ready = visible(
      renderToStaticMarkup(
        <AdvanceForm
          advance={null}
          costCenters={[]}
          projects={[]}
          today="2026-12-07"
          settlementDays={30}
        />,
      ),
    );
    expect(ready).toContain('Purpose');
    expect(ready).toContain('You will need to settle it within 30 days after the trip.');
  });

  it('G3 shows actions only for the status, permission and handoff state', () => {
    const employee = visible(
      renderToStaticMarkup(
        <AdvanceActions advance={advance} canClaim today="2027-02-05" canRecover={false} />,
      ),
    );
    expect(employee).toContain('Settle with a claim');
    expect(employee).toContain('Request refund');
    expect(employee).not.toContain('Send to recovery');

    const withRefund = visible(
      renderToStaticMarkup(
        <AdvanceActions
          advance={{ ...advance, openHandoffKinds: ['advance_refund_due'] }}
          canClaim
          today="2027-02-05"
          canRecover={false}
        />,
      ),
    );
    expect(withRefund).not.toContain('Request refund');

    const finance = visible(
      renderToStaticMarkup(
        <AdvanceActions
          advance={{ ...advance, writeOffEnabled: true }}
          canClaim={false}
          today="2027-02-05"
          canRecover
        />,
      ),
    );
    expect(finance).toContain('Send to recovery');
    expect(finance).toContain('Write off');

    const settled = visible(
      renderToStaticMarkup(
        <AdvanceActions
          advance={{ ...advance, status: 'settled', overdue: false }}
          canClaim
          today="2027-02-05"
          canRecover
        />,
      ),
    );
    expect(settled).not.toContain('Settle with a claim');
    expect(settled).not.toContain('Request refund');
    expect(settled).not.toContain('Send to recovery');
    expect(settled).not.toContain('Write off');
  });
});
