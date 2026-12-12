import { describe, expect, it } from 'vitest';

import {
  CancelDeliveryOrderBodySchema,
  canTransitionDeliveryOrder,
  CreateDeliveryOrderBodySchema,
  DELIVERY_ORDER_STATUSES,
  DeliveryOrderViewSchema,
  DeliveryPlanQuerySchema,
  type DeliveryOrderStatus,
  type DeliveryOrderView,
} from './deliveries.js';

// A literal copy of the map in plan/units/S28.md section 7: a change to the map must change this test too.
const EXPECTED: Readonly<Record<DeliveryOrderStatus, readonly DeliveryOrderStatus[]>> = {
  draft: ['reserved', 'cancelled'],
  reserved: ['draft', 'cancelled', 'dispatched'],
  dispatched: ['delivered'],
  delivered: [],
  cancelled: [],
};

const PAIRS = DELIVERY_ORDER_STATUSES.flatMap((from) =>
  DELIVERY_ORDER_STATUSES.map((to) => [from, to, EXPECTED[from].includes(to)] as const),
);

const ORDER = '7f8d3a52-1c4e-4b8a-9d2f-0a1b2c3d4e5f';
const WAREHOUSE = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const SALES_ORDER = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
const ORDER_LINE = '3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f';
const ITEM = '4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a';
const CUSTOMER = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';

const view: DeliveryOrderView = {
  id: ORDER,
  number: null,
  salesOrderId: SALES_ORDER,
  salesOrderNumber: 'SO-2083-84-0001',
  customerName: 'Dev Customer Co',
  warehouseCode: 'W1',
  plannedOn: null,
  status: 'draft',
  dispatchedAt: null,
  customerPartyId: CUSTOMER,
  projectId: null,
  warehouseId: WAREHOUSE,
  shipTo: { line: 'Test street 1', city: 'Kathmandu', country: 'NP' },
  contactName: null,
  contactPhone: null,
  holdState: null,
  dispatchedOn: null,
  carrierNote: null,
  acknowledgedAt: null,
  receivedByName: null,
  ackDocumentId: null,
  cancelledAt: null,
  cancelReason: null,
  version: 1,
  note: { status: 'none' },
  lines: [],
  can: {
    edit: true,
    reserve: true,
    release: false,
    cancel: true,
    dispatch: false,
    acknowledge: false,
    openReturn: false,
  },
};

describe('allows exactly the delivery order transitions of the table', () => {
  it.each(PAIRS)('%s to %s is %s', (from, to, allowed) => {
    expect(canTransitionDeliveryOrder(from, to)).toBe(allowed);
  });

  it('spot checks', () => {
    expect(canTransitionDeliveryOrder('reserved', 'draft')).toBe(true);
    expect(canTransitionDeliveryOrder('dispatched', 'cancelled')).toBe(false);
  });
});

describe('parses delivery order bodies and the plan query', () => {
  const line = { salesOrderLineId: ORDER_LINE, itemId: ITEM, quantity: '2' };
  const body = { salesOrderId: SALES_ORDER, warehouseId: WAREHOUSE, lines: [line] };
  const parsesCreate = (value: unknown) => CreateDeliveryOrderBodySchema.safeParse(value).success;

  it('needs at least one line above zero and shipTo is optional', () => {
    expect(parsesCreate(body)).toBe(true);
    expect(parsesCreate({ ...body, lines: [] })).toBe(false);
    expect(parsesCreate({ ...body, lines: [{ ...line, quantity: '0' }] })).toBe(false);
  });

  it('refuses a blank cancel reason', () => {
    const cancel = { reason: 'Customer moved the date', expectedVersion: 1 };
    expect(CancelDeliveryOrderBodySchema.safeParse(cancel).success).toBe(true);
    expect(
      CancelDeliveryOrderBodySchema.safeParse({ ...cancel, reason: '  ' }).success,
    ).toBe(false);
  });

  it('takes exactly one of the sales order id and number', () => {
    const both = { salesOrderId: SALES_ORDER, salesOrderNumber: 'SO-1' };
    expect(DeliveryPlanQuerySchema.safeParse({}).success).toBe(false);
    expect(DeliveryPlanQuerySchema.safeParse(both).success).toBe(false);
    expect(DeliveryPlanQuerySchema.safeParse({ salesOrderId: SALES_ORDER }).success).toBe(true);
    expect(DeliveryPlanQuerySchema.safeParse({ salesOrderNumber: 'SO-1' }).success).toBe(true);
  });

  it('refuses an unknown key on the view', () => {
    expect(DeliveryOrderViewSchema.safeParse(view).success).toBe(true);
    expect(DeliveryOrderViewSchema.safeParse({ ...view, extra: true }).success).toBe(false);
  });
});
