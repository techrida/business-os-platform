import {
  STOCK_COUNT_SCOPE_KINDS,
  STOCK_COUNT_SCOPE_LABEL,
  STOCK_COUNT_STATUSES,
  STOCK_COUNT_STATUS_LABEL,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { statusTone } from './model';

describe('stock count page helpers', () => {
  it('labels every status and scope', () => {
    expect(STOCK_COUNT_STATUS_LABEL).toEqual({
      draft: 'Draft',
      counting: 'Counting',
      submitted: 'Submitted',
      adjusting: 'Adjustment waiting',
      closed: 'Closed',
      cancelled: 'Cancelled',
    });
    expect(STOCK_COUNT_SCOPE_LABEL).toEqual({
      all: 'Everything',
      locations: 'Chosen locations',
      categories: 'Chosen categories',
    });
    expect([...Object.keys(STOCK_COUNT_STATUS_LABEL)].sort()).toEqual(
      [...STOCK_COUNT_STATUSES].sort(),
    );
    expect([...Object.keys(STOCK_COUNT_SCOPE_LABEL)].sort()).toEqual(
      [...STOCK_COUNT_SCOPE_KINDS].sort(),
    );
  });

  it('gives each status its badge tone', () => {
    expect(STOCK_COUNT_STATUSES.map(statusTone)).toEqual([
      'neutral',
      'info',
      'warning',
      'warning',
      'success',
      'neutral',
    ]);
  });
});
