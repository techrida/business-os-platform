import { describe, expect, it } from 'vitest';

import { fromLocationProblem, toLocationProblem, transferCan } from './stock-transfer.rules.js';

describe('allowed actions and location rules', () => {
  it('allows actions only for drafts or dispatched transfers and permitted callers', () => {
    expect(transferCan('draft', true)).toEqual({
      edit: true,
      dispatch: true,
      receive: false,
      cancel: true,
    });
    expect(transferCan('dispatched', true)).toEqual({
      edit: false,
      dispatch: false,
      receive: true,
      cancel: false,
    });
    expect(transferCan('received', true)).toEqual({
      edit: false,
      dispatch: false,
      receive: false,
      cancel: false,
    });
    expect(transferCan('draft', false)).toEqual({
      edit: false,
      dispatch: false,
      receive: false,
      cancel: false,
    });
  });

  it('restricts from and to locations by warehouse and kind', () => {
    expect(
      fromLocationProblem({
        kind: 'transit',
        locationWarehouseId: 'warehouse-a',
        fromWarehouseId: 'warehouse-a',
        toWarehouseId: 'warehouse-a',
        fromWarehouseCode: 'W1',
      }),
    ).toBe('Choose a from location in W1.');

    const quarantine = {
      kind: 'quarantine' as const,
      locationWarehouseId: 'warehouse-a',
      fromWarehouseId: 'warehouse-a',
      fromWarehouseCode: 'W1',
    };
    expect(fromLocationProblem({ ...quarantine, toWarehouseId: 'warehouse-b' })).toBe(
      'Stock in quarantine moves only inside its warehouse.',
    );
    expect(fromLocationProblem({ ...quarantine, toWarehouseId: 'warehouse-a' })).toBeNull();

    expect(
      toLocationProblem({
        kind: 'storage',
        locationWarehouseId: 'warehouse-a',
        toWarehouseId: 'warehouse-b',
        toWarehouseCode: 'W2',
      }),
    ).toBe('Choose a to location in W2.');
  });
});
