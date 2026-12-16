import { randomUUID } from 'node:crypto';

import { SUPPLY_CUSTOMER_RETURN_RECEIVED } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { buildCustomerReturnPostingEvent } from './stock-return.posting';

const RETURN_ID = randomUUID();
const CUSTOMER_ID = randomUUID();
const CAT_X = randomUUID();
const CAT_Y = randomUUID();
const PROJECT = randomUUID();

describe('buildCustomerReturnPostingEvent', () => {
  it('groups by category, drops zero, carries the customer and project', () => {
    const event = buildCustomerReturnPostingEvent({
      returnId: RETURN_ID,
      number: 'RMA-2082/83-00001',
      receivedOn: '2026-12-14',
      customerPartyId: CUSTOMER_ID,
      projectId: PROJECT,
      lines: [
        { valueNpr: '300.00', categoryId: CAT_X },
        { valueNpr: '200.00', categoryId: CAT_X },
        { valueNpr: '0.00', categoryId: CAT_Y },
      ],
    });
    expect(event).toEqual({
      eventType: SUPPLY_CUSTOMER_RETURN_RECEIVED,
      sourceType: 'stock_return',
      sourceId: RETURN_ID,
      accountingDate: '2026-12-14',
      documentDate: '2026-12-14',
      documentNumber: 'RMA-2082/83-00001',
      currency: 'NPR',
      fxRate: '1',
      party: { kind: 'customer', id: CUSTOMER_ID },
      components: [
        {
          key: 'cogs_returned',
          amount: '500.00',
          amountNpr: '500.00',
          link: { ownerType: 'catalog_category', ownerId: CAT_X },
          dims: { projectId: PROJECT },
        },
      ],
    });
    expect(event).not.toHaveProperty('fxSource');
    expect(event).not.toHaveProperty('fxDate');
    expect(event).not.toHaveProperty('reverses');

    expect(
      buildCustomerReturnPostingEvent({
        returnId: RETURN_ID,
        number: 'RMA-2082/83-00002',
        receivedOn: '2026-12-14',
        customerPartyId: CUSTOMER_ID,
        projectId: null,
        lines: [{ valueNpr: '0.00', categoryId: CAT_X }],
      }),
    ).toBeNull();
  });
});
