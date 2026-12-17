import { describe, expect, it } from 'vitest';

import { nextContractStatus } from './contract-dates';

describe('contract dates', () => {
  it('a signed contract starts and ends by its dates', () => {
    const today = '2083-05-10';

    expect(
      nextContractStatus({ status: 'draft', effectiveFrom: null, effectiveTo: null }, today),
    ).toBe('active');
    expect(
      nextContractStatus({ status: 'draft', effectiveFrom: today, effectiveTo: null }, today),
    ).toBe('active');
    expect(
      nextContractStatus(
        { status: 'draft', effectiveFrom: '2083-05-11', effectiveTo: null },
        today,
      ),
    ).toBeNull();
    expect(
      nextContractStatus(
        { status: 'draft', effectiveFrom: null, effectiveTo: '2083-05-09' },
        today,
      ),
    ).toBe('expired');
    expect(
      nextContractStatus({ status: 'active', effectiveFrom: null, effectiveTo: today }, today),
    ).toBeNull();
    expect(
      nextContractStatus(
        { status: 'active', effectiveFrom: null, effectiveTo: '2083-05-09' },
        today,
      ),
    ).toBe('expired');
    expect(
      nextContractStatus(
        { status: 'active', effectiveFrom: '2083-06-01', effectiveTo: null },
        today,
      ),
    ).toBeNull();
  });
});
