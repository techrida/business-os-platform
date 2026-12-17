import { describe, expect, it } from 'vitest';

import { WorkflowSpecSchema } from '@bos/contracts';

import {
  BANK_RECONCILIATION_WORKFLOW_SPEC,
  bookLineDto,
  reconciliationDifference,
} from './bank-reconciliation.rules';
import { BANK_RECONCILIATION_WORKFLOW_SPEC as SEEDED_BANK_RECONCILIATION_SPEC } from '../../../../../../tools/seed-zitadel/src/workflow-specs';

describe('bank reconciliation rules', () => {
  it('R1 the difference subtracts timing items from each balance; DTO maps money in and out', () => {
    expect(
      reconciliationDifference({
        statementBalance: '1000.00',
        bookBalance: '900.00',
        timingStatement: [{ credit: '150.00', debit: '0' }],
        timingBook: [{ debitNpr: '50.00', amount: '50.00' }],
      }),
    ).toBe('0.00');

    expect(
      reconciliationDifference({
        statementBalance: '1000.00',
        bookBalance: '900.00',
        timingStatement: [],
        timingBook: [],
      }),
    ).toBe('100.00');

    expect(
      bookLineDto(
        {
          journalLineId: 'credit-line',
          date: '2026-08-05',
          debitNpr: '0',
          amount: '30.00',
          sourceType: 'bank_entry',
          sourceNumber: null,
          memo: null,
        },
        false,
      ),
    ).toMatchObject({ moneyIn: '0.00', moneyOut: '30.00' });
  });

  it('R3 the reconciliation spec equals the seed copy', () => {
    expect(BANK_RECONCILIATION_WORKFLOW_SPEC).toStrictEqual(SEEDED_BANK_RECONCILIATION_SPEC);
    expect(WorkflowSpecSchema.parse(BANK_RECONCILIATION_WORKFLOW_SPEC)).toStrictEqual(
      WorkflowSpecSchema.parse(SEEDED_BANK_RECONCILIATION_SPEC),
    );
  });
});
