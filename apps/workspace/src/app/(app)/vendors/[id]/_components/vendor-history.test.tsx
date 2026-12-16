import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { VendorHistory } from './vendor-history';

const row = (over: Record<string, unknown> = {}) => ({
  kind: 'purchase_order' as const,
  id: '11111111-1111-4111-8111-111111111111',
  number: 'PO-2082/83-00001',
  status: 'partially_received',
  date: '2026-12-01',
  amountNpr: '12345.00',
  ...over,
});
const html = (element: React.ReactElement) => renderToStaticMarkup(element);
const numberSystems = DEFAULT_NUMBER_SYSTEMS;

describe('VendorHistory', () => {
  it('shows the table, links a purchase order, and pages older', () => {
    const out = html(
      <VendorHistory
        result={{
          status: 'fulfilled',
          value: Array.from({ length: 50 }, (_, i) => row({ id: `${i + 1}` })),
        }}
        page={1}
        here="/vendors/vendor-id"
        numberSystems={numberSystems}
      />,
    );
    for (const heading of ['Type', 'Number', 'Status', 'Date', 'Amount (NPR)']) {
      expect(out).toContain(heading);
    }
    expect(out).toContain('href="/procurement/orders/1"');
    expect(out).toContain('href="/vendors/vendor-id?historyPage=2"');
    expect(out).toContain('Older');
    expect(out).toContain('Partially received');
  });

  it('shows an empty vendor history on the first page', () => {
    const out = html(
      <VendorHistory
        result={{ status: 'fulfilled', value: [] }}
        page={1}
        here="/vendors/vendor-id"
        numberSystems={numberSystems}
      />,
    );
    expect(out).toContain('Nothing with this vendor yet');
  });
});
