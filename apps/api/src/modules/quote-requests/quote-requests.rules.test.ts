// Unit tests of the pure quote request rules: server-side price snapshots, visibility, and the strict portal shape.
import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { SellableCatalogItem } from '../client-catalog/catalog-items';
import {
  resolveQuoteRequestLines,
  toPortalCatalogItem,
  toPortalQuoteRequest,
  toPortalStatus,
} from './quote-requests.rules';

const ITEM_ID = '1b000000-0000-4000-8000-000000000001';
const ITEM: SellableCatalogItem = {
  id: ITEM_ID,
  code: 'ITEM-1',
  name: 'Steel pipe',
  categoryName: 'Pipes',
  unitName: 'nos',
  unitPrice: '120.50',
  currencyCode: 'NPR',
  hsCode: '7306',
  defaultTaxCodeId: '2c000000-0000-4000-8000-000000000001',
  supplyKind: 'goods',
};
const VISIBLE = new Map([[ITEM.id, ITEM]]);

describe('quote request rules', () => {
  it('snapshots a database item name and price from the catalogue, ignoring what the client sent', () => {
    const [line] = resolveQuoteRequestLines(
      [{ catalogItemId: ITEM_ID, itemName: 'Not the real name', quantity: '2' }],
      VISIBLE,
    );
    expect(line).toEqual({
      lineOrder: 1,
      catalogItemId: ITEM_ID,
      itemName: 'Steel pipe',
      quantity: '2',
      unitPrice: '120.50',
      notes: null,
    });
  });

  it('gives a custom item its trimmed name and no price', () => {
    const [line] = resolveQuoteRequestLines(
      [{ itemName: '  Installation  ', quantity: '1.5', notes: '  on site ' }],
      VISIBLE,
    );
    expect(line).toEqual({
      lineOrder: 1,
      catalogItemId: null,
      itemName: 'Installation',
      quantity: '1.5',
      unitPrice: null,
      notes: 'on site',
    });
  });

  it('refuses an item the customer cannot see, a zero quantity and a blank name', () => {
    expect(() =>
      resolveQuoteRequestLines(
        [
          {
            catalogItemId: '1b000000-0000-4000-8000-000000000099',
            itemName: 'Hidden',
            quantity: '1',
          },
        ],
        VISIBLE,
      ),
    ).toThrow(UnprocessableEntityException);
    expect(() => resolveQuoteRequestLines([{ itemName: 'Thing', quantity: '0' }], VISIBLE)).toThrow(
      BadRequestException,
    );
    expect(() => resolveQuoteRequestLines([{ itemName: '   ', quantity: '1' }], VISIBLE)).toThrow(
      BadRequestException,
    );
  });

  it('the portal catalog item carries only the six allowed fields (no HS code or cost)', () => {
    const out = toPortalCatalogItem(ITEM);
    expect(out).toEqual({
      id: ITEM.id,
      code: 'ITEM-1',
      name: 'Steel pipe',
      unitName: 'nos',
      unitPrice: '120.50',
      currencyCode: 'NPR',
    });
    expect(Object.keys(out).sort()).toEqual(
      ['code', 'currencyCode', 'id', 'name', 'unitName', 'unitPrice'].sort(),
    );
  });

  it('maps converted to quoted, requested to requested and dismissed to dismissed', () => {
    expect(toPortalStatus('requested')).toBe('requested');
    expect(toPortalStatus('converted')).toBe('quoted');
    expect(toPortalStatus('dismissed')).toBe('dismissed');
    const request = toPortalQuoteRequest({
      id: '3d000000-0000-4000-8000-000000000001',
      tenantId: '0a000000-0000-4000-8000-000000000001',
      organizationId: '0a000000-0000-4000-8000-000000000002',
      customerId: '0a000000-0000-4000-8000-000000000003',
      requestNumber: 'RQ-2082/83-00001',
      status: 'converted',
      notes: null,
      currencyCode: 'NPR',
      convertedQuotationId: '4e000000-0000-4000-8000-000000000001',
      requestedByUserId: '0a000000-0000-4000-8000-000000000009',
      createdAt: new Date('2026-12-29T10:00:00.000Z'),
      updatedAt: new Date('2026-12-29T11:00:00.000Z'),
      lines: [
        {
          id: '5f000000-0000-4000-8000-000000000001',
          lineOrder: 1,
          catalogItemId: ITEM_ID,
          itemName: 'Steel pipe',
          quantity: '2',
          unitPrice: '120.50',
          notes: null,
        },
      ],
    });
    expect(request).toMatchObject({
      requestNumber: 'RQ-2082/83-00001',
      status: 'quoted',
      createdAt: '2026-12-29T10:00:00.000Z',
      lines: [{ itemName: 'Steel pipe', unitPrice: '120.50' }],
    });
    expect(request).not.toHaveProperty('convertedQuotationId');
  });
});
