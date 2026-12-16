import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import * as root from '../index.js';
import { PaymentDtoSchema } from '../receivables.js';
import { PayoutDtoSchema } from './payouts.js';
import {
  BANK_ENTRY_KINDS,
  BANK_ENTRY_STATUSES,
  BankEntryDtoSchema,
  BankEntryKindSchema,
  BankEntryStatusSchema,
  CancelChequeBodySchema,
  CHEQUE_DIRECTIONS,
  CHEQUE_STATUSES,
  ChequeDirectionSchema,
  ChequeStatusSchema,
  RecordBankEntryBodySchema,
  AssignDepositAccountBodySchema,
} from './bank.js';

const uuid = () => randomUUID();

const payment = () => ({
  id: uuid(),
  customerId: uuid(),
  status: 'submitted',
  method: 'bank_transfer',
  currency: 'NPR',
  amount: '1000.00',
  tdsWithheld: '0.00',
  withholdingCode: null,
  settles: '1000.00',
  receivedOn: '2026-12-01',
  bankReference: null,
  npr: null,
  submittedBy: uuid(),
  submittedVia: 'portal',
  verifiedBy: null,
  verifiedAt: null,
  rejectionReason: null,
  number: null,
  fiscalYear: null,
  proofDocumentIds: [],
  unallocatedAmount: '0.00',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});

describe('bank contracts', () => {
  it('C1 pins the four bank lists', () => {
    expect(BANK_ENTRY_KINDS).toEqual([
      'transfer',
      'bank_charge',
      'interest',
      'cash_deposit',
      'cash_withdrawal',
    ]);
    expect(BANK_ENTRY_STATUSES).toEqual(['recorded', 'confirmed', 'reversed']);
    expect(CHEQUE_DIRECTIONS).toEqual(['issued', 'received']);
    expect(CHEQUE_STATUSES).toEqual(['open', 'cleared', 'bounced', 'cancelled', 'stale']);
    for (const schema of [
      BankEntryKindSchema,
      BankEntryStatusSchema,
      ChequeDirectionSchema,
      ChequeStatusSchema,
    ]) {
      expect(schema.safeParse('other').success).toBe(false);
    }
  });

  it('C2 refuses an unknown field and a zero amount on a bank entry', () => {
    const valid = {
      kind: 'bank_charge',
      fromBankAccountId: uuid(),
      amount: '10.00',
      currency: 'NPR',
      entryDate: '2026-12-01',
    };
    expect(RecordBankEntryBodySchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(RecordBankEntryBodySchema.safeParse({ ...valid, amount: '0' }).success).toBe(false);
  });

  it('C3 needs exactly one deposit account', () => {
    const bank = uuid();
    const cash = uuid();
    expect(
      AssignDepositAccountBodySchema.safeParse({
        expectedVersion: 1,
        depositBankAccountId: bank,
        depositCashAccountId: cash,
      }).success,
    ).toBe(false);
    expect(AssignDepositAccountBodySchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(
      AssignDepositAccountBodySchema.safeParse({ expectedVersion: 1, depositBankAccountId: bank })
        .success,
    ).toBe(true);
    expect(
      AssignDepositAccountBodySchema.safeParse({ expectedVersion: 1, depositCashAccountId: cash })
        .success,
    ).toBe(true);
  });

  it('C4 cancels a cheque only as cancelled or stale', () => {
    expect(
      CancelChequeBodySchema.safeParse({ expectedVersion: 1, status: 'bounced', reason: 'x' })
        .success,
    ).toBe(false);
    expect(
      CancelChequeBodySchema.safeParse({ expectedVersion: 1, status: 'cancelled', reason: 'x' })
        .success,
    ).toBe(true);
  });

  it('C5 exports the bank contracts from the package root', () => {
    expect(root.BankEntryDtoSchema).toBe(BankEntryDtoSchema);
  });

  it('C6 keeps old receipt and payout fixtures valid', () => {
    expect(PaymentDtoSchema.safeParse(payment()).success).toBe(true);

    const payoutId = uuid();
    expect(
      PayoutDtoSchema.safeParse({
        id: payoutId,
        number: null,
        seq: null,
        fiscalYear: null,
        payeeKind: 'vendor',
        vendorId: uuid(),
        employeeId: null,
        payrollRunId: null,
        direction: 'pay',
        paymentRequestId: null,
        method: 'bank_transfer',
        fromBankAccountId: null,
        fromCashAccountId: uuid(),
        payeeBankLast4: null,
        currency: 'NPR',
        amount: '100.00',
        paidOn: '2026-12-01',
        bankReference: null,
        chequeId: uuid(),
        status: 'recorded',
        recordedBy: uuid(),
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
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        payeeName: 'Supplier',
        fromAccountName: 'Petty cash',
        recordedByName: 'Accountant',
        confirmedByName: null,
        paymentRequestNumber: null,
        batchId: null,
        batchNumber: null,
      }).success,
    ).toBe(true);
  });
});
