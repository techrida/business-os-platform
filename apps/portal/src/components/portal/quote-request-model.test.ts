import { describe, expect, it } from 'vitest';

import type { PortalQuoteRequestCatalogItem } from '@bos/contracts';

import {
  emptyLine,
  estimatedTotal,
  lineAmount,
  lineProblem,
  matchCatalogItem,
  payloadOf,
  plainQuantity,
  requestProblem,
} from './quote-request-model';

const ITEM: PortalQuoteRequestCatalogItem = {
  id: '1b000000-0000-4000-8000-000000000001',
  code: 'ITEM-1',
  name: 'Steel pipe',
  unitName: 'nos',
  unitPrice: '120.50',
  currencyCode: 'NPR',
};

describe('quote request model', () => {
  it('works out a line total and the estimated total from priced lines only', () => {
    expect(lineAmount('2', '120.50')).toBe('241.00');
    expect(lineAmount('1.5', '10.00')).toBe('15.00');
    expect(lineAmount('0', '10.00')).toBeNull();
    expect(lineAmount('2', null)).toBeNull();
    expect(
      estimatedTotal([
        { ...emptyLine('a'), unitPrice: '120.50', quantity: '2' },
        { ...emptyLine('b'), unitPrice: null, quantity: '3' },
        { ...emptyLine('c'), unitPrice: '10.00', quantity: '1.5' },
      ]),
    ).toBe('256.00');
  });

  it('matches a catalogue item by exact name or code', () => {
    expect(matchCatalogItem([ITEM], 'Steel pipe')).toEqual(ITEM);
    expect(matchCatalogItem([ITEM], 'item-1')).toEqual(ITEM);
    expect(matchCatalogItem([ITEM], 'Something else')).toBeUndefined();
    expect(matchCatalogItem([ITEM], '   ')).toBeUndefined();
  });

  it('refuses a blank item or a quantity that is not above zero', () => {
    expect(lineProblem({ itemText: '', quantity: '1' })).toContain('item');
    expect(lineProblem({ itemText: 'X', quantity: '0' })).toContain('quantity');
    expect(lineProblem({ itemText: 'X', quantity: 'abc' })).toContain('quantity');
    expect(lineProblem({ itemText: 'X', quantity: '1.5' })).toBeNull();
    expect(requestProblem([{ ...emptyLine('a'), itemText: 'X', quantity: '1' }])).toBeNull();
    expect(requestProblem([])).toContain('at least one');
  });

  it('builds the payload with a trimmed name, plain quantity, and only the id when chosen', () => {
    expect(
      payloadOf(
        [
          { key: 'a', itemText: ' Steel pipe ', catalogItemId: ITEM.id, quantity: '1,200' },
          { key: 'b', itemText: ' Installation ', catalogItemId: null, quantity: '2' },
        ],
        '  Please quote  ',
      ),
    ).toEqual({
      notes: 'Please quote',
      lines: [
        { catalogItemId: ITEM.id, itemName: 'Steel pipe', quantity: '1200' },
        { catalogItemId: null, itemName: 'Installation', quantity: '2' },
      ],
    });
    expect(
      payloadOf([{ key: 'a', itemText: 'X', catalogItemId: null, quantity: '.5' }], '  '),
    ).toEqual({ lines: [{ catalogItemId: null, itemName: 'X', quantity: '0.5' }] });
    expect(plainQuantity('1,000.50')).toBe('1000.50');
  });
});
