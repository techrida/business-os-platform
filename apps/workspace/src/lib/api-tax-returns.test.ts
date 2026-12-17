import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TaxReturnDto } from '@bos/contracts';

import type { Session } from './session';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));

const {
  amendTaxReturn,
  fileTaxReturn,
  getTaxReturn,
  listTaxReturns,
  openTaxReturn,
  prepareTaxReturn,
  recordTaxPayment,
} = await import('./api-tax-returns');

const session = { roles: ['finance'] } as Session;
const ID = '11111111-1111-4111-8111-111111111111';
const dto: TaxReturnDto = {
  id: ID,
  kind: 'vat',
  fiscalPeriodId: '22222222-2222-4222-8222-222222222222',
  revision: 1,
  status: 'draft',
  figures: {
    salesTaxableNpr: '0.00',
    salesExemptNpr: '0.00',
    salesExportNpr: '0.00',
    outputVatNpr: '0.00',
    purchasesTaxableNpr: '0.00',
    purchasesExemptNpr: '0.00',
    importsTaxableNpr: '0.00',
    inputVatNpr: '0.00',
    creditNotesVatNpr: '0.00',
    debitNotesVatNpr: '0.00',
    broughtForwardNpr: '0.00',
    netPayableNpr: '0.00',
    carryForwardNpr: '0.00',
  },
  preparedBy: null,
  preparedAt: null,
  filedOn: null,
  filedBy: null,
  filingReference: null,
  proofDocumentId: null,
  version: 1,
  createdAt: '2026-11-20T00:00:00Z',
  updatedAt: '2026-11-20T00:00:00Z',
  periodName: 'Kartik 2083',
  isExample: false,
  paidNpr: '0.00',
  filingEnabled: false,
  tieOut: null,
};
const payout = {
  id: ID,
  number: null,
  seq: null,
  fiscalYear: null,
  payeeKind: 'tax_authority',
  vendorId: null,
  employeeId: null,
  direction: 'pay',
  paymentRequestId: null,
  payrollRunId: null,
  method: 'bank_transfer',
  fromBankAccountId: ID,
  fromCashAccountId: null,
  payeeBankLast4: null,
  currency: 'NPR',
  amount: '100.00',
  paidOn: '2026-11-20',
  bankReference: null,
  chequeId: null,
  status: 'recorded',
  recordedBy: ID,
  confirmedBy: null,
  confirmedAt: null,
  soleEligibleReason: null,
  rejectionReason: null,
  reversalReason: null,
  reversedBy: null,
  reversedAt: null,
  fxRate: null,
  fxSource: null,
  fxDate: null,
  amountNpr: null,
  version: 1,
  createdAt: '2026-11-20T00:00:00Z',
  updatedAt: '2026-11-20T00:00:00Z',
  payeeName: 'Inland Revenue Department',
  fromAccountName: 'Main',
  recordedByName: 'Finance',
  confirmedByName: null,
  paymentRequestNumber: null,
  batchId: null,
  batchNumber: null,
  lines: [],
  proofDocumentIds: [],
  requestOutstanding: null,
};
const KEY = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('W1 calls the tax return routes with the idempotency key', () => {
  it('calls each route with its path, method and key', async () => {
    api.apiFetch.mockImplementation((_s: unknown, path: string) =>
      Promise.resolve(
        Response.json(
          path.startsWith('/v1/tax/payments')
            ? payout
            : path.includes('?') && !path.includes('/returns/')
              ? [dto]
              : dto,
          {
            headers: { 'x-total-count': '1' },
          },
        ),
      ),
    );
    expect(await listTaxReturns(session, { kind: 'vat', fiscalYearId: ID, limit: 100 })).toEqual({
      items: [dto],
      total: 1,
    });
    expect(api.apiFetch.mock.calls[0]?.[1]).toBe(
      `/v1/tax/returns?kind=vat&fiscalYearId=${ID}&limit=100`,
    );

    await getTaxReturn(session, ID);
    expect(api.apiFetch.mock.calls[1]?.[1]).toBe(`/v1/tax/returns/${ID}`);
    await getTaxReturn(session, ID, { export: '1' });
    expect(api.apiFetch.mock.calls[2]?.[1]).toBe(`/v1/tax/returns/${ID}/export`);
    expect((api.apiFetch.mock.calls[2]?.[2] as RequestInit).method).toBe('POST');

    await openTaxReturn(session, { kind: 'vat', fiscalPeriodId: ID }, KEY);
    expect(api.apiFetch.mock.calls[3]?.[1]).toBe('/v1/tax/returns');
    expect(api.apiFetch.mock.calls[3]?.[2]).toMatchObject({ method: 'POST' });
    expect((api.apiFetch.mock.calls[3]?.[2] as RequestInit).headers).toMatchObject({
      'idempotency-key': KEY,
    });

    await prepareTaxReturn(session, ID, 2, KEY);
    expect(api.apiFetch.mock.calls[4]?.[1]).toBe(`/v1/tax/returns/${ID}/prepare`);
    expect((api.apiFetch.mock.calls[4]?.[2] as RequestInit).body).toBe(
      JSON.stringify({ expectedVersion: 2 }),
    );

    await fileTaxReturn(
      session,
      ID,
      { expectedVersion: 2, filedOn: '2026-11-20', filingReference: 'IRD-1', proofDocumentId: ID },
      KEY,
    );
    expect(api.apiFetch.mock.calls[5]?.[1]).toBe(`/v1/tax/returns/${ID}/file`);
    await amendTaxReturn(session, ID, { expectedVersion: 3, reason: 'Missed' }, KEY);
    expect(api.apiFetch.mock.calls[6]?.[1]).toBe(`/v1/tax/returns/${ID}/amend`);

    await recordTaxPayment(
      session,
      {
        lines: [{ kind: 'vat', fiscalPeriodId: ID, amount: '100.00' }],
        method: 'bank_transfer',
        fromBankAccountId: ID,
        paidOn: '2026-11-20',
      },
      KEY,
    );
    expect(api.apiFetch.mock.calls[7]?.[1]).toBe('/v1/tax/payments');
    expect((api.apiFetch.mock.calls[7]?.[2] as RequestInit).headers).toMatchObject({
      'idempotency-key': KEY,
    });
  });
});
