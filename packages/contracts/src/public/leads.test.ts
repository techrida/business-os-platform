import { describe, expect, it } from 'vitest';

import { PublicLeadCreatedDtoSchema } from './leads.js';

describe('public lead response', () => {
  it('L1 the public lead answer is an id and created', () => {
    expect(
      PublicLeadCreatedDtoSchema.safeParse({
        id: '00000000-0000-4000-8000-000000000001',
        created: true,
      }).success,
    ).toBe(true);
    expect(PublicLeadCreatedDtoSchema.safeParse({ id: 'x', created: true }).success).toBe(false);
    expect(
      PublicLeadCreatedDtoSchema.safeParse({ id: '00000000-0000-4000-8000-000000000001' }).success,
    ).toBe(false);
  });
});
