import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CreateVendorDeliveryNoticeBody } from '@bos/contracts';

import type { Session } from './session';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: mocks.apiFetch,
}));

const { submitVendorDeliveryNotice, withdrawVendorDeliveryNotice } = await import(
  './api.vendor-delivery-notices'
);

const session = { accessToken: 't' } as Session;
const PO = '9b2d7a1e-5c3f-4e8a-8f10-2a6b7c8d9e01';
const DOC = '0f8fad5b-d9cb-469f-a165-70867728950e';
const NOTICE = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const KEY = '3b241101-e2bb-4255-8caf-4136c566a962';

const body: CreateVendorDeliveryNoticeBody = {
  purchaseOrderId: PO,
  vendorReference: 'CH-1',
  dispatchedOn: '2026-12-01',
  documentIds: [DOC],
};

const view = {
  id: NOTICE,
  purchaseOrderId: PO,
  purchaseOrderNumber: 'PO-QA-1',
  vendorReference: 'CH-1',
  dispatchedOn: '2026-12-01',
  expectedOn: null,
  status: 'submitted',
  documents: [{ documentId: DOC, filename: 'challan.pdf', scanStatus: 'clean' }],
  lines: [],
  createdAt: '2026-12-01T05:00:00.000Z',
};

const answer = (status: number, b: unknown) =>
  Promise.resolve(new Response(JSON.stringify(b), { status }));
const lastCall = () => mocks.apiFetch.mock.calls.at(-1) as [unknown, string, RequestInit];

beforeEach(() => {
  mocks.apiFetch.mockReset();
});

describe('vendor delivery notice client', () => {
  it('posts the notice with its key and parses the answer', async () => {
    mocks.apiFetch.mockReturnValueOnce(answer(201, view));
    await expect(submitVendorDeliveryNotice(session, body, KEY)).resolves.toEqual(view);
    const [, path, init] = lastCall();
    expect(path).toBe('/v1/portal/vendor/delivery-notices');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('idempotency-key')).toBe(KEY);
    expect(JSON.parse(init.body as string)).toEqual(body);

    mocks.apiFetch.mockClear();
    await expect(
      submitVendorDeliveryNotice(
        session,
        { ...body, vendorId: PO } as unknown as CreateVendorDeliveryNoticeBody,
        KEY,
      ),
    ).rejects.toThrow();
    expect(mocks.apiFetch).not.toHaveBeenCalled();

    mocks.apiFetch.mockReturnValueOnce(answer(200, { ...view, status: 'withdrawn' }));
    await withdrawVendorDeliveryNotice(session, NOTICE, KEY);
    expect(lastCall()[1]).toBe(`/v1/portal/vendor/delivery-notices/${NOTICE}/withdraw`);
  });
});
