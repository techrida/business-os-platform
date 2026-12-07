import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  STOCK_STATUS_LABELS,
  StockStatusBadge,
  stockStatusTone,
  type StockStatusKind,
} from './stock-status-badge';

// Every value of names/supply/ui.md section 5 for the nine kinds.
const VALUES: Record<StockStatusKind, string[]> = {
  serial: [
    'in_stock',
    'reserved',
    'delivered',
    'issued',
    'quarantine',
    'scrapped',
    'returned_to_vendor',
    'removed',
  ],
  delivery: ['draft', 'reserved', 'dispatched', 'delivered', 'cancelled'],
  issue: ['draft', 'posted', 'discarded'],
  transfer: ['draft', 'dispatched', 'received', 'cancelled'],
  adjustment: ['draft', 'pending_approval', 'approved', 'rejected', 'discarded'],
  count: ['draft', 'counting', 'submitted', 'adjusting', 'closed', 'cancelled'],
  return: ['draft', 'authorised', 'received', 'closed', 'cancelled', 'dispatched', 'settled'],
  notice: ['submitted', 'received', 'withdrawn'],
  acknowledgement: ['awaiting', 'acknowledged', 'cannot_fulfil'],
};

const html = (kind: StockStatusKind, status: string) =>
  renderToStaticMarkup(<StockStatusBadge kind={kind} status={status} />);

describe('labels and colours every stock status', () => {
  it('labels and colours every stock status', () => {
    expect(html('serial', 'in_stock')).toMatch(/class="[^"]*success[^"]*">In stock</);
    expect(html('adjustment', 'pending_approval')).toMatch(
      /class="[^"]*warning[^"]*">Waiting for approval</,
    );
    expect(html('serial', 'scrapped')).toMatch(/class="[^"]*error[^"]*">Scrapped</);
    expect(html('serial', 'lost')).toContain('>lost<');
    expect(stockStatusTone('lost')).toBe('neutral');
    for (const [kind, values] of Object.entries(VALUES) as [StockStatusKind, string[]][]) {
      expect(Object.keys(STOCK_STATUS_LABELS[kind]).sort(), kind).toEqual([...values].sort());
      for (const value of values) {
        expect(STOCK_STATUS_LABELS[kind][value], `${kind}.${value}`).toMatch(/^[A-Z]/);
      }
    }
  });
});
