import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

// Settings > Integrations > Webhooks (design-platform.md:364): the list for a reader; Add, Send test, Pause, Resume
// and Delete for a holder of integrations.webhooks.write. The page runs the real requireSection against mocked live
// grants. The Server Actions hide behind the Client Components, stubbed here to a button with its aria-label.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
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
const api = vi.hoisted(() => ({ listWebhooks: vi.fn() }));
vi.mock('@/lib/api-webhooks', () => api);
vi.mock('./webhook-forms', () => ({
  AddWebhookButton: () => <button type="button">Add webhook</button>,
  SendTestButton: ({ name }: { name: string }) => (
    <button type="button" aria-label={`Send test to ${name}`}>
      Send test
    </button>
  ),
  PauseButton: ({ name }: { name: string }) => (
    <button type="button" aria-label={`Pause ${name}`}>
      Pause
    </button>
  ),
  ResumeButton: ({ name }: { name: string }) => (
    <button type="button" aria-label={`Resume ${name}`}>
      Resume
    </button>
  ),
  DeleteWebhookButton: ({ name }: { name: string }) => (
    <button type="button" aria-label={`Delete ${name}`}>
      Delete
    </button>
  ),
}));

const { default: WebhooksPage, metadata } = await import('./page');
const { ApiError } = await import('@/lib/api');

const WID = '11111111-1111-4111-8111-111111111111';
const WID2 = '55555555-5555-4555-8555-555555555555';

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

const grants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});
const READ = 'integrations.webhooks.read';
const WRITE = 'integrations.webhooks.write';

const render = async () => renderToStaticMarkup((await WebhooksPage()) as ReactElement);
// Tags out, and the apostrophe React escapes back in, so a sentence reads as on screen.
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
});

describe('the webhooks page', () => {
  it('is titled for the browser tab and offers Add webhook to a writer', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    const html = await render();

    expect(metadata.title).toBe('Webhooks · Business OS');
    expect(text(html)).toContain('Webhooks');
    expect(count(html, '>Add webhook</button>')).toBe(1);
  });

  it('lists each webhook with its link, address, events, status and last delivery', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listWebhooks.mockResolvedValue([
      hook({ lastDelivery: { status: 'delivered', at: '2026-12-04T06:00:00.000Z' } }),
      hook({
        id: WID2,
        name: 'Old',
        status: 'disabled',
        disabledReason: 'Switched off after 20 deliveries in a row failed.',
      }),
    ]);
    const html = await render();
    const words = text(html);

    expect(html).toContain(`href="/settings/integrations/webhooks/${WID}"`);
    for (const part of [
      'https://books.example.com/hook',
      'approval.decided',
      'Active',
      'Delivered, ',
      'Switched off',
      'Switched off after 20 deliveries in a row failed.',
    ]) {
      expect(words).toContain(part);
    }
    expect(html).toContain('aria-label="Pause Books sync"');
    expect(html).toContain('aria-label="Resume Old"');
    expect(html).not.toContain('aria-label="Pause Old"');
  });

  it('says there are no webhooks yet', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listWebhooks.mockResolvedValue([]);
    const html = await render();

    expect(text(html)).toContain('No webhooks yet');
  });

  it('shows an error instead of an empty list when the list cannot be read', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listWebhooks.mockRejectedValue(new ApiError(403, 'x', {}));
    const html = await render();

    expect(text(html)).toContain("You don't have permission to view webhooks.");
    expect(text(html)).not.toContain('No webhooks yet');
  });

  it('a reader sees no write button; write buttons sit in the phone-hidden wrapper', async () => {
    getMe.mockResolvedValue(grants(READ));
    const readerHtml = await render();
    expect(text(readerHtml)).toContain('Books sync');
    expect(readerHtml).not.toContain('Add webhook');
    expect(readerHtml).not.toContain('Send test');
    expect(readerHtml).not.toContain('Pause');
    expect(readerHtml).not.toContain('Delete');

    getMe.mockResolvedValue(grants(READ, WRITE));
    const writerHtml = await render();
    // CSS modules in tests return the class key, so the wrapper carries "wideOnly".
    expect(writerHtml).toMatch(/<div class="[^"]*wideOnly[^"]*"><button[^>]*>Add webhook</);
    expect(writerHtml).toMatch(/<div class="[^"]*wideOnly[^"]*"><div class="[^"]*rowActions/);
  });

  it('sends a person without integrations.webhooks.read away', async () => {
    getMe.mockResolvedValue(grants('integrations.api_clients.read'));
    const error = await render().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message.startsWith('REDIRECT:')).toBe(true);
    expect((error as Error).message).not.toBe('REDIRECT:/settings/integrations/webhooks');
  });
});
