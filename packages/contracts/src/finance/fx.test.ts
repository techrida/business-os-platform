import { describe, expect, it } from 'vitest';

import { APPROVAL_FACTS } from '../approval-facts.js';
import {
  CreateFxRevaluationBodySchema,
  CorrectFxRateBodySchema,
  FX_RATE_CORRECTION_STATUSES,
  FX_REVALUATION_RUN_STATUSES,
} from '../finance/index.js';
import {
  FX_RATE_CORRECTION_STATUSES as DB_FX_RATE_CORRECTION_STATUSES,
  FX_REVALUATION_RUN_STATUSES as DB_FX_REVALUATION_RUN_STATUSES,
} from '../../../db/src/schema/fx.js';

describe('FX contracts (F22)', () => {
  it('parses the fx bodies strictly', () => {
    expect(
      CorrectFxRateBodySchema.safeParse({ newRateNpr: '1.1234567', reason: 'Fix' }).success,
    ).toBe(false);
    expect(
      CorrectFxRateBodySchema.safeParse({ newRateNpr: '1.123456', reason: '  ' }).success,
    ).toBe(false);
    expect(
      CorrectFxRateBodySchema.safeParse({ newRateNpr: '1.123456', reason: 'Fix', extra: true })
        .success,
    ).toBe(false);
    expect(
      CreateFxRevaluationBodySchema.safeParse({
        fiscalPeriodId: '8d6bc2c4-38a4-42af-961c-5cbbffbd1503',
        extra: true,
      }).success,
    ).toBe(false);
    expect(CorrectFxRateBodySchema.parse({ newRateNpr: '1.123456', reason: '  Fix  ' })).toEqual({
      newRateNpr: '1.123456',
      reason: 'Fix',
    });
    expect(
      CreateFxRevaluationBodySchema.safeParse({
        fiscalPeriodId: '8d6bc2c4-38a4-42af-961c-5cbbffbd1503',
      }).success,
    ).toBe(true);
  });

  it('repeats the database enum lists', () => {
    expect(FX_RATE_CORRECTION_STATUSES).toEqual(DB_FX_RATE_CORRECTION_STATUSES);
    expect(FX_REVALUATION_RUN_STATUSES).toEqual(DB_FX_REVALUATION_RUN_STATUSES);
  });

  it('lists the facts of both fx workflows', () => {
    expect(APPROVAL_FACTS.fx_rate_correction).toEqual([
      {
        key: 'currency',
        label: 'Currency',
        kind: 'choice',
        options: [
          { value: 'INR', label: 'INR' },
          { value: 'USD', label: 'USD' },
        ],
      },
    ]);
    expect(APPROVAL_FACTS.fx_revaluation).toEqual([
      { key: 'amountNpr', label: 'Gains and losses together (NPR)', kind: 'money' },
    ]);
  });
});
