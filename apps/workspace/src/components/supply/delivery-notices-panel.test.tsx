import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: ['warehouse'], accessToken: 'tok' }),
}));
const client = vi.hoisted(() => ({ listPoDeliveryNotices: vi.fn() }));
vi.mock('@/lib/api-delivery-notices', () => client);

const { DeliveryNoticesPanel } = await import('./delivery-notices-panel');

const PO = '11111111-1111-4111-8111-111111111111';
const NOTICE = '22222222-2222-4222-8222-222222222222';
const DOC = '33333333-3333-4333-8333-333333333333';

const notice = {
  id: NOTICE,
  purchaseOrderId: PO,
  purchaseOrderNumber: 'PO-1',
  vendorReference: 'CH-1',
  dispatchedOn: '2026-12-01',
  expectedOn: '2026-12-04',
  status: 'submitted' as const,
  receiptId: null,
  documents: [{ documentId: DOC, filename: 'challan.pdf', scanStatus: 'clean' as const }],
  lines: [],
  createdAt: '2026-12-01T05:00:00.000Z',
};

const render = async (can: (permission: string) => boolean): Promise<string> =>
  renderToStaticMarkup(await DeliveryNoticesPanel({ purchaseOrderId: PO, can }));

beforeEach(() => {
  client.listPoDeliveryNotices.mockReset();
});

describe('DeliveryNoticesPanel', () => {
  it('shows the notices with their files and the start link, and hides itself without the keys', async () => {
    client.listPoDeliveryNotices.mockResolvedValue([notice]);
    const html = await render((p) => p === 'procurement.receipt.confirm');
    expect(html).toContain('Delivery notices from the vendor');
    expect(html).toContain('CH-1');
    expect(html).toContain('Expected 2026-12-04');
    expect(html).toContain('challan.pdf');
    expect(html).not.toContain('Checking the file...');
    expect(html).toContain('Submitted');
    expect(html).toContain(
      `href="/procurement/receipts/new?po=${PO}&amp;notice=${NOTICE}"`,
    );

    const issueOnly = await render((p) => p === 'procurement.po.issue');
    expect(issueOnly).toContain('CH-1');
    expect(issueOnly).not.toContain('Start from delivery notice');

    client.listPoDeliveryNotices.mockClear();
    expect(await render(() => false)).toBe('');
    expect(client.listPoDeliveryNotices).not.toHaveBeenCalled();

    client.listPoDeliveryNotices.mockResolvedValue([]);
    expect(await render(() => true)).toContain('No delivery notices yet');
  });
});
