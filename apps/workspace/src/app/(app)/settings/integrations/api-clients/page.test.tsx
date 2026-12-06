import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiClientDto } from '@bos/contracts';

import type { Session } from '@/lib/session';

// Settings > Integrations > API clients (design-platform.md:363): the list for a reader, Create and Revoke for a
// holder of integrations.api_clients.write. The page runs the real requireSection against mocked live grants.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/integrations/api-clients',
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
const api = vi.hoisted(() => ({
  listApiClients: vi.fn(),
  createApiClient: vi.fn(),
  revokeApiClient: vi.fn(),
}));
vi.mock('@/lib/api-api-clients', () => api);
vi.mock('./api-client-forms', () => ({
  NewApiClientButton: () => <button type="button">New API client</button>,
  RevokeApiClientButton: ({ name }: { name: string }) => (
    <button type="button" aria-label={`Revoke ${name}`}>
      Revoke
    </button>
  ),
}));

const { default: ApiClientsPage, metadata } = await import('./page');
const { ApiError } = await import('@/lib/api');

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '33333333-3333-4333-8333-333333333333';

const client = (over: Partial<ApiClientDto> = {}): ApiClientDto => ({
  id: ID,
  name: 'Company website',
  permissionKeys: ['crm.lead.write'],
  status: 'active',
  expiresAt: '2027-03-01T00:00:00.000Z',
  lastUsedAt: null,
  requestsPerMinute: 60,
  requestsPerDay: 10000,
  createdAt: '2026-12-01T00:00:00.000Z',
  revokedAt: null,
  ...over,
});

const grants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});
const READ = 'integrations.api_clients.read';
const WRITE = 'integrations.api_clients.write';

const render = async () => renderToStaticMarkup((await ApiClientsPage()) as ReactElement);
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
  api.listApiClients.mockResolvedValue([client()]);
});

describe('the API clients page', () => {
  it('is titled for the browser tab and offers New API client to a writer', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    const html = await render();

    expect(metadata.title).toBe('API clients · Business OS');
    expect(text(html)).toContain('API clients');
    expect(count(html, '>New API client</button>')).toBe(1);
  });

  it('lists name, what it may do as words, last used and status', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listApiClients.mockResolvedValue([
      client(),
      client({
        id: ID2,
        name: 'Old feed',
        status: 'revoked',
        revokedAt: '2026-11-01T00:00:00.000Z',
        lastUsedAt: '2026-10-30T06:00:00.000Z',
      }),
    ]);
    const html = await render();
    const words = text(html);

    for (const header of ['Name', 'May do', 'Last used', 'Status']) {
      expect(html).toContain(`>${header}</th>`);
    }
    for (const part of [
      'Create leads',
      'Never',
      'Active',
      'Revoked',
      'Expires',
      'Up to 60 requests a minute, 10000 a day',
    ]) {
      expect(words).toContain(part);
    }
    expect(html).toContain('aria-label="Revoke Company website"');
    expect(html).not.toContain('aria-label="Revoke Old feed"');
  });

  it('says there are no API clients yet when the list is empty', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listApiClients.mockResolvedValue([]);
    const html = await render();

    expect(text(html)).toContain('No API clients yet');
  });

  it('shows an error instead of an empty list when the list cannot be read', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listApiClients.mockRejectedValue(new ApiError(403, 'x', {}));
    const html = await render();

    expect(text(html)).toContain("You don't have permission to view API clients.");
    expect(text(html)).not.toContain('No API clients yet');
  });

  it('a reader without write sees the list and no create or revoke button; write controls sit in the phone-hidden wrapper', async () => {
    getMe.mockResolvedValue(grants(READ));
    const readerHtml = await render();
    expect(text(readerHtml)).toContain('Company website');
    expect(readerHtml).not.toContain('New API client');
    expect(readerHtml).not.toContain('Revoke');

    getMe.mockResolvedValue(grants(READ, WRITE));
    const writerHtml = await render();
    // CSS modules in tests return the class key, so the wrapper carries "wideOnly".
    expect(writerHtml).toMatch(/<div class="[^"]*wideOnly[^"]*"><button[^>]*>New API client</);
    expect(writerHtml).toMatch(/<div class="[^"]*wideOnly[^"]*"><button[^>]*aria-label="Revoke /);
  });

  it('sends a person without integrations.api_clients.read away', async () => {
    getMe.mockResolvedValue(grants('admin.settings.write'));
    const error = await render().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message.startsWith('REDIRECT:')).toBe(true);
    expect((error as Error).message).not.toBe('REDIRECT:/settings/integrations/api-clients');
  });
});
