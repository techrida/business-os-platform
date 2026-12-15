import { ApiError } from '@/lib/api';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve({ orgKind: 'staff' }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const api = vi.hoisted(() => ({
  dispatchDeliveryOrder: vi.fn(),
  acknowledgeDeliveryOrder: vi.fn(),
}));
vi.mock('@/lib/api-deliveries', () => api);

const { acknowledgeDeliveryOrderAction, dispatchDeliveryOrderAction } = await import('./actions');

const ID = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const previous = { key: KEY };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

function apiError(status: number, code: string, message: string) {
  return new ApiError(status, 'x', {
    error: { code, message, correlationId: 'corr-12345678' },
  });
}

beforeEach(() => {
  api.dispatchDeliveryOrder.mockReset();
  api.acknowledgeDeliveryOrder.mockReset();
});

describe('W9 dispatch and acknowledgement actions', () => {
  it('asks for a dispatch date before calling the API', async () => {
    const state = await dispatchDeliveryOrderAction(
      previous,
      form({ id: ID, expectedVersion: '4', dispatchedOn: '', idempotencyKey: KEY }),
    );
    expect(state.errors?.dispatchedOn).toBe('Choose the dispatch date.');
    expect(state.key).toBe(KEY);
    expect(api.dispatchDeliveryOrder).not.toHaveBeenCalled();
  });

  it('dispatches with an empty carrier note omitted and surfaces a hold refusal', async () => {
    api.dispatchDeliveryOrder.mockResolvedValue({ number: 'DO-2083-0001' });
    expect(
      await dispatchDeliveryOrderAction(
        previous,
        form({
          id: ID,
          expectedVersion: '4',
          dispatchedOn: '2026-12-05',
          carrierNote: '   ',
          idempotencyKey: KEY,
        }),
      ),
    ).toMatchObject({ done: 'Dispatched. Delivery order DO-2083-0001.' });
    expect(api.dispatchDeliveryOrder).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      { expectedVersion: 4, dispatchedOn: '2026-12-05' },
      KEY,
    );

    api.dispatchDeliveryOrder.mockRejectedValueOnce(
      apiError(409, 'delivery_hold', 'The order is on hold.'),
    );
    const blocked = await dispatchDeliveryOrderAction(
      previous,
      form({ id: ID, expectedVersion: '4', dispatchedOn: '2026-12-05', idempotencyKey: KEY }),
    );
    expect(blocked).toMatchObject({
      error: 'Dispatch is blocked: the order is on hold',
      reload: true,
    });
    expect(blocked.key).not.toBe(KEY);
  });

  it('holds the acknowledgement key while signed-note scanning is pending', async () => {
    api.acknowledgeDeliveryOrder.mockRejectedValueOnce(
      apiError(422, 'evidence_required', 'Wait until the signed delivery note has been checked.'),
    );
    const state = await acknowledgeDeliveryOrderAction(
      previous,
      form({
        id: ID,
        expectedVersion: '5',
        receivedByName: 'QA Receiver',
        ackDocumentId: DOC,
        idempotencyKey: KEY,
      }),
    );
    expect(state).toEqual({
      key: KEY,
      error: 'Wait until the signed delivery note has been checked.',
    });
    expect(api.acknowledgeDeliveryOrder).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      { expectedVersion: 5, receivedByName: 'QA Receiver', ackDocumentId: DOC },
      KEY,
    );
  });

  it('records a delivery with the confirmed success message and rotates the key', async () => {
    api.acknowledgeDeliveryOrder.mockResolvedValue({ number: 'DO-2083-0001' });
    const state = await acknowledgeDeliveryOrderAction(
      previous,
      form({
        id: ID,
        expectedVersion: '5',
        receivedByName: 'QA Receiver',
        ackDocumentId: DOC,
        idempotencyKey: KEY,
      }),
    );
    expect(state).toMatchObject({ done: 'Delivery recorded.' });
    expect(state.key).not.toBe(KEY);
  });
});
