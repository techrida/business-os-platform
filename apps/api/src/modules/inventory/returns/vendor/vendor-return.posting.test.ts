import { randomUUID } from 'node:crypto';

import { SUPPLY_VENDOR_RETURN_DISPATCHED } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { buildVendorReturnPostingEvent } from './vendor-return.posting';

const RETURN_ID = randomUUID();
const VENDOR_ID = randomUUID();
const CAT_X = randomUUID();
const CAT_Y = randomUUID();
const PROJECT = randomUUID();

describe('buildVendorReturnPostingEvent', () => {
  it('groups by category, drops zero parts, carries the vendor and project', () => {
    const event = buildVendorReturnPostingEvent({
      returnId: RETURN_ID,
      number: 'RTV-2082/83-00001',
      dispatchedOn: '2026-12-14',
      vendorId: VENDOR_ID,
      projectId: PROJECT,
      lines: [
        { unbilledNpr: '100.00', billedNpr: '0.00', categoryId: CAT_X },
        { unbilledNpr: '50.00', billedNpr: '200.00', categoryId: CAT_X },
        { unbilledNpr: '0.00', billedNpr: '0.00', categoryId: CAT_Y },
      ],
    });
    expect(event).toEqual({
      eventType: SUPPLY_VENDOR_RETURN_DISPATCHED,
      sourceType: 'stock_return',
      sourceId: RETURN_ID,
      accountingDate: '2026-12-14',
      documentDate: '2026-12-14',
      documentNumber: 'RTV-2082/83-00001',
      currency: 'NPR',
      fxRate: '1',
      party: { kind: 'vendor', id: VENDOR_ID },
      components: [
        {
          key: 'unbilled',
          amount: '150.00',
          amountNpr: '150.00',
          link: { ownerType: 'catalog_category', ownerId: CAT_X },
          dims: { projectId: PROJECT },
        },
        {
          key: 'billed',
          amount: '200.00',
          amountNpr: '200.00',
          link: { ownerType: 'catalog_category', ownerId: CAT_X },
          dims: { projectId: PROJECT },
        },
      ],
    });
    expect(event?.eventType).toBe('supply.vendor_return.dispatched');
    expect(event).not.toHaveProperty('fxSource');
    expect(event).not.toHaveProperty('fxDate');
    expect(event).not.toHaveProperty('reverses');

    expect(
      buildVendorReturnPostingEvent({
        returnId: RETURN_ID,
        number: 'RTV-2082/83-00002',
        dispatchedOn: '2026-12-14',
        vendorId: VENDOR_ID,
        projectId: null,
        lines: [{ unbilledNpr: '0.00', billedNpr: '0.00', categoryId: CAT_X }],
      }),
    ).toBeNull();
  });
});
