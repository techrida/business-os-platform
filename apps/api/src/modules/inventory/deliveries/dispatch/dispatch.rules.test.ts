import { PostingEventV2Schema, SUPPLY_DISPATCH_CONFIRMED } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { PostedMovement } from '../../stock/stock-ledger.types';
import { dispatchComponents, dispatchPostingEvent } from './dispatch-posting';
import { holdStateFromGate, warrantyEnd } from './hold-state';

const movement = (categoryId: string, valueNpr: string): PostedMovement => ({
  movementId: '10000000-0000-4000-8000-000000000001',
  sourceLineId: '10000000-0000-4000-8000-000000000002',
  movementType: 'delivery',
  itemId: '10000000-0000-4000-8000-000000000003',
  categoryId,
  quantity: '1.0000',
  valueNpr,
  serials: [],
});

const input = {
  deliveryOrderId: '10000000-0000-4000-8000-000000000004',
  number: 'DO-2083-0001',
  dispatchedOn: '2026-12-05',
  customerPartyId: '10000000-0000-4000-8000-000000000005',
  projectId: '10000000-0000-4000-8000-000000000006',
  movements: [
    movement('10000000-0000-4000-8000-000000000007', '-440.00'),
    movement('10000000-0000-4000-8000-000000000007', '-60.00'),
    movement('10000000-0000-4000-8000-000000000008', '0.00'),
  ],
};

describe('delivery dispatch rules', () => {
  it('maps release states and computes the warranty end', () => {
    expect(
      holdStateFromGate({
        held: false,
        kind: 'manual',
        reason: null,
        releasedBy: null,
        releasedAt: null,
      }),
    ).toBe('override');
    expect(
      holdStateFromGate({
        held: false,
        kind: 'advance_paid',
        reason: null,
        releasedBy: null,
        releasedAt: null,
      }),
    ).toBe('advance_paid');
    expect(
      holdStateFromGate({
        held: false,
        kind: 'credit_terms',
        reason: null,
        releasedBy: null,
        releasedAt: null,
      }),
    ).toBe('credit_terms');
    expect(
      holdStateFromGate({
        held: false,
        kind: null,
        reason: null,
        releasedBy: null,
        releasedAt: null,
      }),
    ).toBe('no_advance');
    expect(() =>
      holdStateFromGate({
        held: true,
        kind: null,
        reason: 'held',
        releasedBy: null,
        releasedAt: null,
      }),
    ).toThrow('holdStateFromGate: a held order cannot be dispatched');

    expect(warrantyEnd('2026-12-05', 12)).toBe('2027-12-05');
    expect(warrantyEnd('2027-01-31', 1)).toBe('2027-02-28');
    expect(warrantyEnd('2028-01-31', 1)).toBe('2028-02-29');
    expect(warrantyEnd('2026-12-05', null)).toBeNull();
    expect(warrantyEnd('2026-12-05', 0)).toBeNull();
  });

  it('builds positive COGS components and the dispatch event', () => {
    expect(dispatchComponents(input)).toEqual([
      {
        key: 'cogs',
        amount: '500.00',
        amountNpr: '500.00',
        link: { ownerType: 'catalog_category', ownerId: '10000000-0000-4000-8000-000000000007' },
        dims: { projectId: input.projectId },
      },
    ]);
    expect(dispatchComponents({ ...input, projectId: null })[0]).not.toHaveProperty('dims');
    const event = dispatchPostingEvent(input);
    expect(PostingEventV2Schema.parse(event)).toMatchObject({
      eventType: SUPPLY_DISPATCH_CONFIRMED,
      sourceType: 'delivery_order',
      sourceId: input.deliveryOrderId,
      accountingDate: input.dispatchedOn,
      party: { kind: 'customer', id: input.customerPartyId },
      currency: 'NPR',
    });
  });
});
