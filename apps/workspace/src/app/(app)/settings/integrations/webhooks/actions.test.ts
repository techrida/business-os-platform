import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({
  createWebhook: vi.fn(),
  deleteWebhook: vi.fn(),
  replayWebhookDelivery: vi.fn(),
  sendWebhookTest: vi.fn(),
  updateWebhook: vi.fn(),
}));
vi.mock('@/lib/api-webhooks', () => api);

const {
  addWebhookAction,
  deleteWebhookAction,
  pauseWebhookAction,
  replayDeliveryAction,
  resumeWebhookAction,
  sendWebhookTestAction,
} = await import('./actions');
const { ADD_WEBHOOK_IDLE } = await import('./state');

const WID = '11111111-1111-4111-8111-111111111111';
const DID = '33333333-3333-4333-8333-333333333333';
const EID = '44444444-4444-4444-8444-444444444444';
const NEXT_DID = '55555555-5555-4555-8555-555555555555';
const KEY = '22222222-2222-4222-8222-222222222222';
const SECRET = 'a'.repeat(64);
const PATH = '/settings/integrations/webhooks';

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

const form = (values: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    for (const one of Array.isArray(value) ? value : [value]) data.append(key, one);
  }
  return data;
};

const errorBody = (code: string, message: string) => ({
  error: { code, message, correlationId: 'c' },
});

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
});

describe('add webhook action', () => {
  it('adds a webhook with the trimmed fields, the ticked events and the form key, and hands back the secret once', async () => {
    api.createWebhook.mockResolvedValue({ subscription: hook(), secret: SECRET });

    const state = await addWebhookAction(
      ADD_WEBHOOK_IDLE,
      form({
        name: ' Books sync ',
        url: ' https://books.example.com/hook ',
        eventTypes: 'approval.decided',
        idempotencyKey: KEY,
      }),
    );

    expect(guard.requireSection).toHaveBeenCalledWith('webhooks');
    expect(api.createWebhook).toHaveBeenCalledExactlyOnceWith(
      session,
      {
        name: 'Books sync',
        url: 'https://books.example.com/hook',
        eventTypes: ['approval.decided'],
      },
      KEY,
    );
    expect(state).toEqual({
      status: 'ok',
      message: 'Added Books sync.',
      secret: SECRET,
      webhookName: 'Books sync',
    });
    expect(cache.revalidatePath).toHaveBeenCalledWith(PATH);
  });

  it('puts each problem under its field, drops unknown events and calls nothing', async () => {
    const state = await addWebhookAction(
      ADD_WEBHOOK_IDLE,
      form({ name: '', url: 'http://x.example', eventTypes: 'no.such.event' }),
    );

    expect(state.status).toBe('error');
    expect(state.fieldErrors).toEqual({
      name: 'Enter a name.',
      url: 'The address must start with https://.',
      eventTypes: 'Tick at least one event.',
    });
    expect(state.fields).toEqual({ name: '', url: 'http://x.example' });
    expect(api.createWebhook).not.toHaveBeenCalled();
  });

  it('shows a refused address under Address and a taken name under Name, with no secret', async () => {
    api.createWebhook
      .mockRejectedValueOnce(
        new ApiError(
          422,
          'x',
          errorBody(
            'unprocessable',
            'This address cannot be used: it must be a public https address.',
          ),
        ),
      )
      .mockRejectedValueOnce(
        new ApiError(409, 'x', errorBody('conflict', 'A webhook with this name already exists')),
      );

    const refusedUrl = await addWebhookAction(
      ADD_WEBHOOK_IDLE,
      form({
        name: 'Books sync',
        url: 'https://books.example.com/hook',
        eventTypes: 'approval.decided',
        idempotencyKey: KEY,
      }),
    );
    expect(refusedUrl.fieldErrors?.url).toBe(
      'This address cannot be used: it must be a public https address.',
    );
    expect(refusedUrl.secret).toBeUndefined();

    const refusedName = await addWebhookAction(
      ADD_WEBHOOK_IDLE,
      form({
        name: 'Books sync',
        url: 'https://books.example.com/hook',
        eventTypes: 'approval.decided',
        idempotencyKey: KEY,
      }),
    );
    expect(refusedName.fieldErrors?.name).toBe('A webhook with this name already exists');
    expect(refusedName.secret).toBeUndefined();
  });
});

describe('webhook row actions', () => {
  it('reports a test that was answered and one that failed', async () => {
    api.sendWebhookTest
      .mockResolvedValueOnce({ ok: true, responseStatus: 204, error: null, durationMs: 80 })
      .mockResolvedValueOnce({
        ok: false,
        responseStatus: 500,
        error: 'Receiver answered 500',
        durationMs: 90,
      });

    expect(await sendWebhookTestAction(WID)).toEqual({
      status: 'ok',
      message: 'The test delivery was answered with 204.',
    });
    expect(await sendWebhookTestAction(WID)).toEqual({
      status: 'error',
      message: 'The test delivery failed: Receiver answered 500',
    });
  });

  it("pauses with the row's version and the given key", async () => {
    api.updateWebhook.mockResolvedValue(hook({ status: 'paused' }));

    const state = await pauseWebhookAction(WID, 3, KEY);

    expect(api.updateWebhook).toHaveBeenCalledExactlyOnceWith(
      session,
      WID,
      { version: 3, status: 'paused' },
      KEY,
    );
    expect(state).toEqual({ status: 'ok', message: 'Paused Books sync.' });
  });

  it("resumes, and passes the API's sentence when the test delivery fails", async () => {
    api.updateWebhook
      .mockResolvedValueOnce(hook())
      .mockRejectedValueOnce(
        new ApiError(
          409,
          'x',
          errorBody(
            'webhook_test_failed',
            'The test delivery failed, so the webhook was not turned on.',
          ),
        ),
      );

    const resumed = await resumeWebhookAction(WID, 3, KEY);
    expect(api.updateWebhook).toHaveBeenCalledExactlyOnceWith(
      session,
      WID,
      { version: 3, status: 'active' },
      KEY,
    );
    expect(resumed).toEqual({
      status: 'ok',
      message: 'Resumed Books sync. The test delivery was answered.',
    });

    const refused = await resumeWebhookAction(WID, 3, KEY);
    expect(refused).toEqual({
      status: 'error',
      message: 'The test delivery failed, so the webhook was not turned on.',
    });
  });

  it('deletes with a key and confirms', async () => {
    api.deleteWebhook.mockResolvedValue(undefined);

    expect(await deleteWebhookAction(WID, KEY)).toEqual({
      status: 'ok',
      message: 'Webhook deleted.',
    });
    expect(api.deleteWebhook).toHaveBeenCalledExactlyOnceWith(session, WID, KEY);
  });

  it('replays a delivery with the key, refreshes the log, and passes the not-final refusal', async () => {
    api.replayWebhookDelivery
      .mockResolvedValueOnce(delivery({ id: NEXT_DID, replaySeq: 1, status: 'pending' }))
      .mockRejectedValueOnce(
        new ApiError(
          409,
          'x',
          errorBody(
            'webhook_delivery_not_final',
            'Only a delivered or failed delivery can be sent again.',
          ),
        ),
      );

    expect(await replayDeliveryAction(WID, DID, KEY)).toEqual({
      status: 'ok',
      message: 'Sent again. The new delivery is at the top of the list.',
    });
    expect(api.replayWebhookDelivery).toHaveBeenCalledExactlyOnceWith(session, DID, KEY);
    expect(cache.revalidatePath).toHaveBeenCalledWith(`${PATH}/${WID}`);

    expect(await replayDeliveryAction(WID, DID, KEY)).toEqual({
      status: 'error',
      message: 'Only a delivered or failed delivery can be sent again.',
    });
  });

  it('refuses malformed ids or versions without calling the API, and says so on a 403', async () => {
    expect(await pauseWebhookAction('nope', 3)).toEqual({
      status: 'error',
      message: 'That webhook could not be found. Reload the page.',
    });
    expect(await pauseWebhookAction(WID, 0)).toEqual({
      status: 'error',
      message: 'That webhook could not be found. Reload the page.',
    });
    expect(await replayDeliveryAction(WID, 'nope')).toEqual({
      status: 'error',
      message: 'That delivery could not be found. Reload the page.',
    });
    expect(api.updateWebhook).not.toHaveBeenCalled();
    expect(api.replayWebhookDelivery).not.toHaveBeenCalled();

    api.deleteWebhook.mockRejectedValue(new ApiError(403, 'x', {}));
    expect(await deleteWebhookAction(WID)).toEqual({
      status: 'error',
      message: "You don't have permission to delete webhooks.",
    });
  });
});
