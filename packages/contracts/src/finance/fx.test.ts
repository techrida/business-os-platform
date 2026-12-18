import { describe, expect, it } from 'vitest';

import { APPROVAL_FACTS } from '../approval-facts.js';
import { FX_RATE_CORRECTION_STATUSES, FX_REVALUATION_RUN_STATUSES } from '../finance/index.js';
import {
  FX_RATE_CORRECTION_STATUSES as DB_FX_RATE_CORRECTION_STATUSES,
  FX_REVALUATION_RUN_STATUSES as DB_FX_REVALUATION_RUN_STATUSES,
} from '../../../db/src/schema/fx.js';

describe('FX contracts (F22)', () => {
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
