import { describe, expect, it } from 'vitest';

import {
  AcknowledgeDeliveryOrderBodySchema,
  DispatchDeliveryOrderBodySchema,
} from './dispatch.js';

describe('delivery dispatch command bodies', () => {
  it('parses dispatch and acknowledgement bodies', () => {
    expect(
      DispatchDeliveryOrderBodySchema.safeParse({
        dispatchedOn: '2026-12-05',
        expectedVersion: 2,
      }).success,
    ).toBe(true);
    expect(
      DispatchDeliveryOrderBodySchema.safeParse({
        dispatchedOn: '05/12/2026',
        expectedVersion: 2,
      }).success,
    ).toBe(false);
    expect(
      DispatchDeliveryOrderBodySchema.safeParse({
        dispatchedOn: '2026-12-05',
        carrierNote: 'x'.repeat(501),
        expectedVersion: 2,
      }).success,
    ).toBe(false);
    expect(
      DispatchDeliveryOrderBodySchema.safeParse({
        dispatchedOn: '2026-12-05',
        expectedVersion: 2,
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      AcknowledgeDeliveryOrderBodySchema.safeParse({
        receivedByName: '  ',
        ackDocumentId: '70c07d58-d784-4c6c-970b-04ca15ac62f8',
        expectedVersion: 2,
      }).success,
    ).toBe(false);
    expect(
      AcknowledgeDeliveryOrderBodySchema.safeParse({
        receivedByName: 'x'.repeat(121),
        ackDocumentId: '70c07d58-d784-4c6c-970b-04ca15ac62f8',
        expectedVersion: 2,
      }).success,
    ).toBe(false);
    expect(
      AcknowledgeDeliveryOrderBodySchema.safeParse({
        receivedByName: 'Receiver',
        ackDocumentId: 'x',
        expectedVersion: 2,
      }).success,
    ).toBe(false);
  });
});
