import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

// Settings > Integrations > Webhooks > one webhook (design-platform.md:364): its delivery log, newest first, paged
// 25 at a time, with Replay only for a finished delivery and only for a holder of integrations.webhooks.replay.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  usePathname: () => '/settings/integrations/webhooks',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const getMe =
  vi.fn<(token: string) => Promise<{ permissions?: { permission: string; scope: string }[] }>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  getMe: (session: { accessToken: string }) => getMe(session.accessToken),
}));
const api = vi.hoisted(() => ({ listWebhooks: vi.fn(), listWebhookDeliveries: vi.fn() }));
vi.mock('@/lib/api-webhooks', () => api);
vi.mock('../webhook-forms', () => ({
  ReplayButton: ({ label }: { label: string }) => (
    <button type="button" aria-label={`Replay ${label}`}>
      Replay
    </button>
  ),
}));

const { default: WebhookDeliveriesPage, metadata } = await import('./page');
const { ApiError } = await import('@/lib/api');

const WID = '11111111-1111-4111-8111-111111111111';
const WID2 = '55555555-5555-4555-8555-555555555555';
const DID = '33333333-3333-4333-8333-333333333333';
const DID2 = '66666666-6666-4666-8666-666666666666';
const DID3 = '77777777-7777-4777-8777-777777777777';
const EID = '44444444-4444-4444-8444-444444444444';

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

const grants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});
const READ = 'integrations.webhooks.read';
const REPLAY = 'integrations.webhooks.replay';

const render = async (id: string, params: Record<string, string> = {}) =>
  renderToStaticMarkup(
    (await WebhookDeliveriesPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve(params),
    })) as ReactElement,
  );
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replaceAll('&#x27;', "'");
const count = (html: string, needle: string) => html.split(needle).length - 1;

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({
    accessToken: 't',
    orgKind: 'staff',
    roles: ['founder'],
  } as Session);
  api.listWebhooks.mockResolvedValue([hook()]);
  api.listWebhookDeliveries.mockResolvedValue({ items: [delivery()], total: 1 });
});

describe('the webhook delivery log page', () => {
  it('a malformed or unknown id is not found', async () => {
    await expect(render('abc')).rejects.toThrow('NOT_FOUND');
    expect(api.listWebhooks).not.toHaveBeenCalled();
    expect(api.listWebhookDeliveries).not.toHaveBeenCalled();

    await expect(render(WID2)).rejects.toThrow('NOT_FOUND');
    expect(api.listWebhooks).toHaveBeenCalled();
  });

  it('shows the webhook and its deliveries with the five ledger columns', async () => {
    getMe.mockResolvedValue(grants(READ, REPLAY));
    api.listWebhookDeliveries.mockResolvedValue({
      items: [
        delivery(),
        delivery({
          id: DID2,
          status: 'pending',
          attempts: 1,
          responseStatus: null,
          lastError: 'delivery failed: OutboundCallError',
          nextAttemptAt: '2026-12-04T06:01:00.000Z',
          replaySeq: 1,
        }),
      ],
      total: 2,
    });
    const html = await render(WID);
    const words = text(html);

    for (const header of ['Event', 'Status', 'Tries', 'Answer', 'When']) {
      expect(html).toContain(`>${header}</th>`);
    }
    for (const part of [
      'Books sync',
      'Failed',
      'Waiting',
      '500',
      'None',
      'Next try',
      'Sent again (1)',
      'Receiver answered 500',
    ]) {
      expect(words).toContain(part);
    }
  });

  it('pages with 25 rows and the Failed tab filters on dead', async () => {
    getMe.mockResolvedValue(grants(READ, REPLAY));
    api.listWebhookDeliveries.mockResolvedValue({
      items: [
        delivery(),
        delivery({ id: DID2 }),
        delivery({ id: DID3 }),
        delivery({ id: EID }),
        delivery({ id: WID2 }),
      ],
      total: 30,
    });
    const html = await render(WID, { page: '2', status: 'dead' });

    expect(api.listWebhookDeliveries).toHaveBeenCalledWith(expect.anything(), WID, {
      limit: 25,
      offset: 25,
      status: 'dead',
    });
    expect(html).toContain('Delivery pages');
    expect(html).toMatch(/href="[^"]*status=dead[^"]*"/);
  });

  it('offers Replay only on finished deliveries and only with the replay key', async () => {
    getMe.mockResolvedValue(grants(READ, REPLAY));
    api.listWebhookDeliveries.mockResolvedValue({
      items: [
        delivery(),
        delivery({ id: DID2, status: 'delivered', deliveredAt: '2026-12-04T06:05:00.000Z' }),
        delivery({ id: DID3, status: 'pending' }),
      ],
      total: 3,
    });
    const withReplay = await render(WID);
    expect(count(withReplay, 'aria-label="Replay ')).toBe(2);

    getMe.mockResolvedValue(grants(READ));
    const readOnly = await render(WID);
    expect(count(readOnly, 'aria-label="Replay ')).toBe(0);
  });

  it('shows an error with Try again when the webhooks cannot be read, and a message when the deliveries cannot', async () => {
    getMe.mockResolvedValue(grants(READ, REPLAY));
    api.listWebhooks.mockRejectedValue(new ApiError(500, 'x', {}));
    const failedList = await render(WID);
    expect(text(failedList)).toContain(
      'The platform API did not answer as expected. Try again in a moment.',
    );
    expect(text(failedList)).toContain('Try again');

    api.listWebhooks.mockResolvedValue([hook()]);
    api.listWebhookDeliveries.mockRejectedValue(
      new ApiError(404, 'x', {
        error: { code: 'not_found', message: 'Webhook not found', correlationId: 'c' },
      }),
    );
    const failedDeliveries = await render(WID);
    expect(text(failedDeliveries)).toContain('Webhook not found');
    expect(text(failedDeliveries)).not.toContain('No deliveries yet');
  });
});
