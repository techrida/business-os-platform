// The delivery gate's answer (P7 C27): a strict status with three release kinds, and the order detail's release
// kinds name the credit-terms release too.
import { describe, expect, it } from 'vitest';

import { DELIVERY_GATE_RELEASE_KINDS, DeliveryGateStatusSchema } from './delivery-gate.js';
import { DELIVERY_RELEASE_KINDS } from './sales.js';

describe('delivery gate status (C27)', () => {
  it('the gate status is strict and names three release kinds', () => {
    expect(DELIVERY_GATE_RELEASE_KINDS).toEqual(['manual', 'advance_paid', 'credit_terms']);
    const held = {
      held: true,
      kind: null,
      reason: 'Waiting for the advance payment or a release',
      releasedBy: null,
      releasedAt: null,
    };
    expect(DeliveryGateStatusSchema.parse(held)).toEqual(held);
    expect(DeliveryGateStatusSchema.safeParse({ ...held, extra: 1 }).success).toBe(false);
    expect(DELIVERY_RELEASE_KINDS).toContain('credit_terms');
  });
});
