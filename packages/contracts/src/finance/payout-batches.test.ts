// Shapes of the payment batch contracts (P7 unit F14).
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  BANK_FILE_FORMAT_LABEL,
  ConfirmPayoutBatchBodySchema,
  CreatePayoutBatchBodySchema,
  PayoutBatchDetailDtoSchema,
  PayoutBatchDtoSchema,
} from './payout-batches.js';
import { PayoutDtoSchema, PayoutListQuerySchema } from './payouts.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-12-06T04:00:00.000Z';

const basePayout = () => ({
  id: UUID_1,
  number: null,
  seq: null,
  fiscalYear: null,
  payeeKind: 'vendor' as const,
  vendorId: UUID_2,
  employeeId: null,
  payrollRunId: null,
  direction: 'pay' as const,
  paymentRequestId: UUID_2,
  method: 'bank_transfer' as const,
  fromBankAccountId: UUID_2,
  fromCashAccountId: null,
  payeeBankLast4: '6789',
  currency: 'NPR' as const,
  amount: '400.00',
  paidOn: '2026-12-06',
  bankReference: 'NIBL-0001',
  chequeId: null,
  status: 'recorded' as const,
  recordedBy: UUID_2,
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
  createdAt: NOW,
  updatedAt: NOW,
  payeeName: 'Himal Supplies',
  fromAccountName: 'Operating account',
  recordedByName: 'Asha Rai',
  confirmedByName: null,
  paymentRequestNumber: 'PAY-0042',
  batchId: null,
  batchNumber: null,
});

describe('payment batch contracts', () => {
  it('C1 create takes 1 to 500 payout ids and nothing else', () => {
    expect(
      CreatePayoutBatchBodySchema.safeParse({ fromBankAccountId: UUID_1, payoutIds: [] }).success,
    ).toBe(false);
    expect(
      CreatePayoutBatchBodySchema.safeParse({
        fromBankAccountId: UUID_1,
        payoutIds: Array.from({ length: 501 }, () => randomUUID()),
      }).success,
    ).toBe(false);
    expect(
      CreatePayoutBatchBodySchema.safeParse({
        fromBankAccountId: UUID_1,
        payoutIds: [UUID_2],
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      CreatePayoutBatchBodySchema.safeParse({ fromBankAccountId: UUID_1, payoutIds: [UUID_2] })
        .success,
    ).toBe(true);
    expect(
      CreatePayoutBatchBodySchema.safeParse({
        fromBankAccountId: UUID_1,
        payoutIds: Array.from({ length: 500 }, () => randomUUID()),
      }).success,
    ).toBe(true);
  });

  it('C2 a failed result needs a reason', () => {
    const parsed = ConfirmPayoutBatchBodySchema.safeParse({
      expectedVersion: 1,
      results: [{ payoutId: UUID_1, outcome: 'failed' }],
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.path).toEqual(['results', 0, 'failureReason']);
    }
  });

  it('C3 the batch DTO parses an exported batch', () => {
    const sample = {
      id: UUID_1,
      number: 'PB-2082/83-00001',
      seq: 1,
      fiscalYear: '2082/83',
      fromBankAccountId: UUID_2,
      currency: 'NPR' as const,
      status: 'exported' as const,
      containsSalary: false,
      exportDocumentId: UUID_2,
      exportedAt: NOW,
      exportedBy: UUID_2,
      exportCount: 1,
      totalAmount: '400.00',
      confirmedBy: null,
      confirmedAt: null,
      createdBy: UUID_2,
      version: 2,
      createdAt: NOW,
      updatedAt: NOW,
      fromAccountName: 'Operating account',
      payoutCount: 1,
      formatConfirmed: false,
    };
    expect(PayoutBatchDtoSchema.parse(sample)).toEqual(sample);
    const detail = {
      ...sample,
      payouts: [basePayout()],
      payoutIdsWithoutProof: [UUID_1],
    };
    expect(PayoutBatchDetailDtoSchema.parse(detail)).toEqual(detail);
  });

  it('C4 the format label text', () => {
    expect(BANK_FILE_FORMAT_LABEL).toBe('Format not confirmed by the bank');
  });

  it('C5 payouts can be listed by batch', () => {
    expect(PayoutListQuerySchema.parse({ batchId: UUID_1 })).toMatchObject({ batchId: UUID_1 });
    const row = { ...basePayout(), batchId: UUID_1, batchNumber: 'PB-2082/83-00001' };
    expect(PayoutDtoSchema.parse(row)).toEqual(row);
  });
});
