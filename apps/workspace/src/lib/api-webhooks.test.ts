import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from './api';
import {
  createWebhook,
  deleteWebhook,
  listWebhookDeliveries,
  listWebhooks,
  replayWebhookDelivery,
  sendWebhookTest,
  updateWebhook,
} from './api-webhooks';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const WID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const DID = '33333333-3333-4333-8333-333333333333';
const EID = '44444444-4444-4444-8444-444444444444';
const NEXT_DID = '55555555-5555-4555-8555-555555555555';
const SECRET = 'a'.repeat(64);
const session = { roles: ['founder'] } as Session;

const hook = (over: Record<string, unknown> = {}) => ({
  id: WID,
  name: 'Books sync',
  url: 'https://books.example.com/hook',
  eventTypes: ['approval.decided'],
  status: 'active',
  consecutiveFailures: 0,
  disabledReason: null,
  lastDelivery: null,
  version: 3,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

const delivery = (over: Record<string, unknown> = {}) => ({
  id: DID,
  subscriptionId: WID,
  eventId: EID,
  eventType: 'approval.decided',
  replaySeq: 0,
  status: 'dead',
  attempts: 5,
  nextAttemptAt: null,
  responseStatus: 500,
  lastError: 'Receiver answered 500',
  deliveredAt: null,
  createdAt: '2026-12-04T06:00:00.000Z',
  ...over,
});

const reply = (body: unknown, status = 200) =>
  vi
    .mocked(apiFetch)
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

beforeEach(() => vi.clearAllMocks());

describe('webhooks client', () => {
  it('lists webhooks from the items envelope', async () => {
    reply({ items: [hook()] });
    expect(await listWebhooks(session)).toEqual([hook()]);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(session, '/v1/webhooks', undefined);
  });

  it('adds a webhook with POST and returns the secret', async () => {
    reply({ subscription: hook(), secret: SECRET }, 201);
    const result = await createWebhook(
      session,
      {
        name: 'Books sync',
        url: 'https://books.example.com/hook',
        eventTypes: ['approval.decided'],
      },
      KEY,
    );
    expect(result.secret).toBe(SECRET);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(session, '/v1/webhooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': KEY },
      body: JSON.stringify({
        name: 'Books sync',
        url: 'https://books.example.com/hook',
        eventTypes: ['approval.decided'],
      }),
    });
  });

  it('pauses with PATCH, the version, the status and the idempotency key', async () => {
    reply(hook({ status: 'paused', version: 4 }));
    expect(await updateWebhook(session, WID, { version: 3, status: 'paused' }, KEY)).toEqual(
      hook({ status: 'paused', version: 4 }),
    );
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(session, '/v1/webhooks/' + WID, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'idempotency-key': KEY },
      body: JSON.stringify({ version: 3, status: 'paused' }),
    });
  });

  it('deletes with DELETE and the key and reads the empty 204', async () => {
    vi.mocked(apiFetch).mockImplementation(() =>
      Promise.resolve(new Response(null, { status: 204 })),
    );
    await expect(deleteWebhook(session, WID, KEY)).resolves.toBeUndefined();
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(session, '/v1/webhooks/' + WID, {
      method: 'DELETE',
      headers: { 'idempotency-key': KEY },
    });
  });

  it('reads one page of deliveries with limit, offset and status', async () => {
    reply({ items: [delivery()], total: 31 });
    const page = await listWebhookDeliveries(session, WID, {
      limit: 25,
      offset: 25,
      status: 'dead',
    });
    expect(page.total).toBe(31);
    expect(page.items).toEqual([delivery()]);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/webhooks/' + WID + '/deliveries?limit=25&offset=25&status=dead',
      undefined,
    );
  });

  it('sends a test with no key and replays a delivery with a key', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: false, responseStatus: null, error: 'timeout', durationMs: 10000 }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(delivery({ id: NEXT_DID, replaySeq: 1, status: 'pending' })), {
          status: 201,
        }),
      );

    const test = await sendWebhookTest(session, WID);
    const replay = await replayWebhookDelivery(session, DID, KEY);

    expect(test).toEqual({ ok: false, responseStatus: null, error: 'timeout', durationMs: 10000 });
    expect(replay.replaySeq).toBe(1);
    expect(vi.mocked(apiFetch).mock.calls[0]).toEqual([
      session,
      '/v1/webhooks/' + WID + '/test',
      { method: 'POST' },
    ]);
    expect(vi.mocked(apiFetch).mock.calls[1]).toEqual([
      session,
      '/v1/webhooks/deliveries/' + DID + '/replay',
      { method: 'POST', headers: { 'idempotency-key': KEY } },
    ]);
  });
});
