import { describe, expect, it } from 'vitest';

import {
  customerReturnCan,
  lineDecision,
  returnLineValue,
  type LineDecisionState,
} from './stock-return.rules';

const base: LineDecisionState = {
  disposition: null,
  dispositionDocumentId: null,
  dispositionAt: null,
  adjustmentStatus: null,
};

describe('lineDecision', () => {
  it.each<[string, LineDecisionState, 'open' | 'decided' | 'scrap_open']>([
    ['null', { ...base }, 'open'],
    [
      'restock done',
      { ...base, disposition: 'restock', dispositionAt: new Date('2026-12-10T00:00:00Z') },
      'decided',
    ],
    [
      'scrap with pending_approval',
      { ...base, disposition: 'scrap', adjustmentStatus: 'pending_approval' },
      'scrap_open',
    ],
    [
      'scrap with discarded',
      { ...base, disposition: 'scrap', adjustmentStatus: 'discarded' },
      'open',
    ],
    ['rtv without document', { ...base, disposition: 'return_to_vendor' }, 'open'],
    [
      'rtv with document and dispositionAt',
      {
        ...base,
        disposition: 'return_to_vendor',
        dispositionDocumentId: '00000000-0000-4000-8000-000000000001',
        dispositionAt: new Date('2026-12-10T00:00:00Z'),
      },
      'decided',
    ],
  ])('lineDecision and customerReturnCan follow the table: %s', (_name, state, expected) => {
    expect(lineDecision(state)).toBe(expected);
  });
});

describe('customerReturnCan', () => {
  const open: LineDecisionState = { ...base };
  const done: LineDecisionState = {
    ...base,
    disposition: 'restock',
    dispositionAt: new Date('2026-12-10T00:00:00Z'),
  };

  it.each<
    [
      string,
      Parameters<typeof customerReturnCan>[0],
      readonly LineDecisionState[],
      { manage: boolean; move: boolean },
    ]
  >([
    [
      'draft with manage',
      { kind: 'customer', status: 'draft', creditDocumentId: null },
      [open],
      { manage: true, move: false },
    ],
    [
      'draft with move only',
      { kind: 'customer', status: 'draft', creditDocumentId: null },
      [open],
      { manage: false, move: true },
    ],
    [
      'authorised with manage',
      { kind: 'customer', status: 'authorised', creditDocumentId: null },
      [open],
      { manage: true, move: false },
    ],
    [
      'authorised with move',
      { kind: 'customer', status: 'authorised', creditDocumentId: null },
      [open],
      { manage: false, move: true },
    ],
    [
      'received with move and an open line',
      { kind: 'customer', status: 'received', creditDocumentId: null },
      [open],
      { manage: false, move: true },
    ],
    [
      'received with move and all lines decided',
      { kind: 'customer', status: 'received', creditDocumentId: null },
      [done],
      { manage: false, move: true },
    ],
    [
      'received with manage but no move',
      { kind: 'customer', status: 'received', creditDocumentId: null },
      [open],
      { manage: true, move: false },
    ],
    [
      'closed with a credit document',
      {
        kind: 'customer',
        status: 'closed',
        creditDocumentId: '00000000-0000-4000-8000-000000000002',
      },
      [done],
      { manage: true, move: true },
    ],
    [
      'closed without a credit document',
      { kind: 'customer', status: 'closed', creditDocumentId: null },
      [done],
      { manage: true, move: true },
    ],
    [
      'cancelled',
      { kind: 'customer', status: 'cancelled', creditDocumentId: null },
      [done],
      { manage: true, move: true },
    ],
    [
      'vendor draft',
      { kind: 'vendor', status: 'draft', creditDocumentId: null },
      [open],
      { manage: true, move: true },
    ],
  ])('can for %s', (_name, view, lines, grants) => {
    const can = customerReturnCan(view, lines, grants);
    expect(can.authorise, 'authorise').toBe(grants.manage && view.status === 'draft');
    expect(can.cancel, 'cancel').toBe(
      grants.manage && (view.status === 'draft' || view.status === 'authorised'),
    );
    expect(can.receive, 'receive').toBe(grants.move && view.status === 'authorised');
    expect(can.dispose, 'dispose').toBe(
      grants.move && view.status === 'received' && lines.some((l) => lineDecision(l) !== 'decided'),
    );
    expect(can.linkCredit, 'linkCredit').toBe(
      grants.manage &&
        ['authorised', 'received', 'closed'].includes(view.status) &&
        view.creditDocumentId === null,
    );
    expect(can.dispatch).toBe(false);
    expect(can.settle).toBe(false);
  });

  it('vendor return only allows cancel of a draft', () => {
    for (const status of ['draft', 'dispatched', 'settled', 'cancelled'] as const) {
      for (const manage of [true, false]) {
        const can = customerReturnCan({ kind: 'vendor', status, creditDocumentId: null }, [open], {
          manage,
          move: true,
        });
        expect(can).toEqual({
          authorise: false,
          cancel: manage && status === 'draft',
          receive: false,
          dispose: false,
          linkCredit: false,
          dispatch: false,
          settle: false,
        });
      }
    }
  });
});
