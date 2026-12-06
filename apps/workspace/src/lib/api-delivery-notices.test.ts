import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from './api';
import { listPoDeliveryNotices } from './api-delivery-notices';
import type { Session } from './session';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: mocks.apiFetch,
}));

const session = { accessToken: 't' } as Session;
const PO = '11111111-1111-4111-8111-111111111111';
const NOTICE = '22222222-2222-4222-8222-222222222222';
const DOC = '33333333-3333-4333-8333-333333333333';

const view = {
  id: NOTICE,
  purchaseOrderId: PO,
  purchaseOrderNumber: 'PO-1',
  vendorReference: 'CH-1',
  dispatchedOn: '2026-12-01',
  expectedOn: null,
  status: 'submitted',
  receiptId: null,
  documents: [{ documentId: DOC, filename: 'challan.pdf', scanStatus: 'clean' }],
  lines: [],
  createdAt: '2026-12-01T05:00:00.000Z',
};

const answer = (status: number, body: unknown): Promise<Response> =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  mocks.apiFetch.mockReset();
});

describe('listPoDeliveryNotices', () => {
  it('asks the PO delivery notices route and parses the views', async () => {
    mocks.apiFetch.mockReturnValueOnce(answer(200, [view]));
    await expect(listPoDeliveryNotices(session, PO)).resolves.toEqual([view]);
    const [, path] = mocks.apiFetch.mock.calls.at(-1) as [unknown, string];
    expect(path).toBe(`/v1/procurement/purchase-orders/${PO}/delivery-notices`);

    mocks.apiFetch.mockReturnValueOnce(answer(200, [{ ...view, status: 'lost' }]));
    const error = await listPoDeliveryNotices(session, PO).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(502);
  });
});
