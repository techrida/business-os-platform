import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { domainEvent } from '../events/registry.js';

describe('GL periods contracts (P7 F05)', () => {
  it('fiscal_period.closed is registered for finance', () => {
    const def = domainEvent('fiscal_period.closed');
    expect(def.owner).toBe('finance');
    expect(def.webhook).toBe(false);
    const payload = {
      periodId: randomUUID(),
      name: 'Shrawan 2082',
      endDate: '2025-08-16',
    };
    expect(def.payload.parse(payload)).toEqual(payload);
  });
});
