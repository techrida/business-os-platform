import { describe, expect, it } from 'vitest';

import {
  CreateQuoteRequestBodySchema,
  PortalQuoteRequestCatalogItemSchema,
  PortalQuoteRequestSchema,
  QuoteRequestDetailSchema,
  UpdateQuoteRequestBodySchema,
} from './quote-requests.js';
import { CreateQuotationBodySchema } from './quotations.js';

const ID = '0a000000-0000-4000-8000-000000000001';

describe('quote request contracts', () => {
  it('accepts a line for a database item and a free-text custom item', () => {
    expect(
      CreateQuoteRequestBodySchema.parse({
        lines: [
          { catalogItemId: ID, itemName: 'Steel pipe', quantity: '2' },
          { itemName: '  Installation service  ', quantity: '1.5', notes: 'On site' },
        ],
      }),
    ).toMatchObject({ lines: [{ quantity: '2' }, { itemName: 'Installation service' }] });
  });

  it('refuses a client-supplied rate, a zero quantity and a blank item name', () => {
    expect(() =>
      CreateQuoteRequestBodySchema.parse({
        lines: [{ catalogItemId: ID, itemName: 'Steel pipe', quantity: '1', unitPrice: '1.00' }],
      }),
    ).toThrow();
    expect(() =>
      CreateQuoteRequestBodySchema.parse({ lines: [{ itemName: 'Thing', quantity: '0' }] }),
    ).toThrow();
    expect(() =>
      CreateQuoteRequestBodySchema.parse({ lines: [{ itemName: '   ', quantity: '1' }] }),
    ).toThrow();
    expect(() => CreateQuoteRequestBodySchema.parse({ lines: [] })).toThrow();
  });

  it('accepts an update body with notes and lines and refuses a client-supplied rate', () => {
    expect(
      UpdateQuoteRequestBodySchema.parse({
        notes: '  Updated notes  ',
        lines: [{ catalogItemId: ID, itemName: 'Steel pipe', quantity: '3' }],
      }),
    ).toMatchObject({ notes: 'Updated notes', lines: [{ quantity: '3' }] });
    expect(() =>
      UpdateQuoteRequestBodySchema.parse({
        lines: [{ catalogItemId: ID, itemName: 'Steel pipe', quantity: '1', unitPrice: '1.00' }],
      }),
    ).toThrow();
    expect(() => UpdateQuoteRequestBodySchema.parse({ lines: [] })).toThrow();
  });

  it('the portal catalog item carries no HS code or standard cost (strict)', () => {
    const item = {
      id: ID,
      code: 'ITEM-1',
      name: 'Steel pipe',
      unitName: 'nos',
      unitPrice: '120.00',
      currencyCode: 'NPR',
    };
    expect(PortalQuoteRequestCatalogItemSchema.parse(item)).toEqual(item);
    expect(() => PortalQuoteRequestCatalogItemSchema.parse({ ...item, hsCode: '7306' })).toThrow();
    expect(() =>
      PortalQuoteRequestCatalogItemSchema.parse({ ...item, standardCost: '90.00' }),
    ).toThrow();
  });

  it('parses a portal request and a staff detail without leaking internal fields', () => {
    const createdAt = '2026-12-29T10:00:00.000Z';
    expect(
      PortalQuoteRequestSchema.parse({
        id: ID,
        requestNumber: 'RQ-2082/83-00001',
        status: 'quoted',
        notes: null,
        currencyCode: 'NPR',
        createdAt,
        lines: [
          {
            id: ID,
            catalogItemId: null,
            itemName: 'Custom item',
            quantity: '1',
            unitPrice: null,
            notes: null,
          },
        ],
      }),
    ).toMatchObject({ status: 'quoted' });
    expect(
      QuoteRequestDetailSchema.parse({
        id: ID,
        requestNumber: 'RQ-2082/83-00001',
        customerId: ID,
        customerName: 'Acme',
        status: 'requested',
        notes: 'Urgent',
        currencyCode: 'NPR',
        convertedQuotationId: null,
        lineCount: 1,
        createdAt,
        lines: [
          {
            id: ID,
            lineOrder: 1,
            catalogItemId: ID,
            itemName: 'Steel pipe',
            quantity: '2',
            unitPrice: '120.00',
            notes: null,
          },
        ],
      }),
    ).toMatchObject({ status: 'requested', lineCount: 1 });
  });

  it('a new quotation starts from exactly one of an opportunity or a quote request', () => {
    const base = {
      currency: 'NPR',
      issueDate: '2026-12-29',
      validUntil: '2027-01-13',
      lines: [{ description: 'x', uom: 'lot', quantity: '1', unitPrice: '1', taxCodeId: ID }],
    };
    expect(CreateQuotationBodySchema.safeParse({ ...base, quoteRequestId: ID }).success).toBe(true);
    expect(CreateQuotationBodySchema.safeParse({ ...base, opportunityId: ID }).success).toBe(true);
    expect(CreateQuotationBodySchema.safeParse(base).success).toBe(false);
    expect(
      CreateQuotationBodySchema.safeParse({ ...base, opportunityId: ID, quoteRequestId: ID })
        .success,
    ).toBe(false);
  });
});
