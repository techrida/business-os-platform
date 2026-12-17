import { describe, expect, it } from 'vitest';

import { periodLabel } from './periods.rules';

describe('period rules', () => {
  it('R3 the period label is the BS month name and year', () => {
    expect(periodLabel(2082, 9)).toBe('Poush 2082');
    expect(periodLabel(2083, 1)).toBe('Baisakh 2083');
  });
});
