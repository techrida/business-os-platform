import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['finance'] as string[] }));
const mocks = vi.hoisted(() => ({ createPaymentRequest: vi.fn() }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(session) }));
vi.mock('@/lib/grants', async () => {
  const { DEFAULT_ROLE_PERMISSIONS } = await import('@bos/contracts');
  return {
    getGrants: () =>
      Promise.resolve(
        new Map(
          session.roles.flatMap((role) =>
            Object.entries(DEFAULT_ROLE_PERMISSIONS[role as keyof typeof DEFAULT_ROLE_PERMISSIONS]),
          ),
        ),
      ),
    hasGrant: (grants: Map<string, string>, permission: string) => grants.has(permission),
  };
});
vi.mock('@/lib/api-payables', () => mocks);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

const { AdvanceRequestForm } = await import('./advance-form');
const { createAdvanceRequestAction } = await import('./advance-actions');
const id = '11111111-1111-4111-8111-111111111111';
const orderId = '22222222-2222-4222-8222-222222222222';
const key = '33333333-3333-4333-8333-333333333333';
const orders = [
  {
    id: orderId,
    number: 'PO-F13-1',
    vendorId: id,
    vendorName: 'Dev Vendor Co',
    currency: 'NPR' as const,
    approvedTotal: '100000.00',
    advancePercent: '20.0000',
    advanceLimit: '20000.00',
    advanceLeft: '5000.00',
  },
  {
    id: '44444444-4444-4444-8444-444444444444',
    number: 'PO-F13-2',
    vendorId: id,
    vendorName: 'Dev Vendor Co',
    currency: 'USD' as const,
    approvedTotal: '1000.00',
    advancePercent: '20.0000',
    advanceLimit: '200.00',
    advanceLeft: '200.00',
  },
];
const accounts = [
  {
    id,
    name: 'NPR operating',
    bankName: 'QA Bank',
    last4: '1234',
    currency: 'NPR' as const,
    status: 'active' as const,
    retiredAt: null,
  },
  {
    id: '55555555-5555-4555-8555-555555555555',
    name: 'USD operating',
    bankName: 'QA Bank',
    last4: '4321',
    currency: 'USD' as const,
    status: 'active' as const,
    retiredAt: null,
  },
];
const formData = (extra: Record<string, string> = {}) => {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    idempotencyKey: key,
    vendorPartyId: id,
    purchaseOrderId: orderId,
    currency: 'NPR',
    fromBankAccountId: id,
    advanceAmount: '15000.00',
    ...extra,
  }))
    form.set(name, value);
  return form;
};

beforeEach(() => {
  vi.clearAllMocks();
  session.roles = ['finance'];
});

it('W1 shows the server-computed amount left and posts an advance with no allocations', async () => {
  const html = renderToStaticMarkup(
    <AdvanceRequestForm orders={orders} bankAccounts={accounts} idempotencyKey={key} />,
  );
  expect(html).toContain('5,000.00 is left');
  expect(html).toContain('name="purchaseOrderId"');
  expect(html).toContain('NPR operating');
  expect(html).not.toContain('USD operating');

  mocks.createPaymentRequest.mockResolvedValue({ id });
  await expect(createAdvanceRequestAction({ key }, formData())).rejects.toThrow(
    `REDIRECT /payables/payment-requests/${id}`,
  );
  expect(mocks.createPaymentRequest).toHaveBeenCalledWith(
    expect.anything(),
    {
      vendorPartyId: id,
      paymentType: 'advance',
      purchaseOrderId: orderId,
      currency: 'NPR',
      fromBankAccountId: id,
      allocations: [],
      advanceAmount: '15000',
    },
    key,
  );
});

it('words an order share refusal for the requester', async () => {
  mocks.createPaymentRequest.mockRejectedValueOnce(
    new ApiError(409, 'refused', {
      error: {
        code: 'ADVANCE_EXCEEDS_ORDER_PERCENT',
        message: 'internal',
        correlationId: 'correlation-1234',
      },
    }),
  );
  const result = await createAdvanceRequestAction({ key }, formData());
  expect(result.error).toBe('This is more than the order allows in advance.');
  expect(result.key).not.toBe(key);
});
