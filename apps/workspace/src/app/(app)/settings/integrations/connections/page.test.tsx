import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { IntegrationAdapterInfoDto, IntegrationConnectionDto } from '@bos/contracts';

import type { Session } from '@/lib/session';

// Settings > Integrations > Connections (design-platform.md:365): one card per connection for a reader, Add, Test
// and Disable for a holder of integrations.connections.write. The page runs the real requireSection against mocked
// live grants.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/integrations/connections',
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
  listAdapters: vi.fn(),
  listConnections: vi.fn(),
  createConnection: vi.fn(),
  updateConnection: vi.fn(),
  testConnection: vi.fn(),
  listConnectionCalls: vi.fn(),
  retryCall: vi.fn(),
}));
vi.mock('@/lib/api-integrations', () => api);
vi.mock('./connection-forms', () => ({
  AddConnectionButton: () => <button type="button">Add connection</button>,
  TestConnectionButton: ({ name }: { name: string }) => (
    <button type="button" aria-label={`Test connection ${name}`}>
      Test connection
    </button>
  ),
  DisableConnectionButton: ({ name }: { name: string }) => (
    <button type="button" aria-label={`Disable ${name}`}>
      Disable
    </button>
  ),
  RetryCallButton: () => null,
}));

const { default: ConnectionsPage, metadata } = await import('./page');
const { ApiError } = await import('@/lib/api');

const CID = '11111111-1111-4111-8111-111111111111';
const CID2 = '33333333-3333-4333-8333-333333333333';
const CID3 = '44444444-4444-4444-8444-444444444444';

const conn = (over: Partial<IntegrationConnectionDto> = {}): IntegrationConnectionDto => ({
  id: CID,
  adapterKey: 'echo',
  name: 'Echo test',
  config: {},
  hasCredentials: false,
  status: 'active',
  consecutiveFailures: 0,
  lastOkAt: '2026-12-04T06:00:00.000Z',
  lastError: null,
  version: 2,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-04T06:00:00.000Z',
  ...over,
});

const adapter: IntegrationAdapterInfoDto = {
  key: 'echo',
  operations: ['echo'],
  hasInbound: true,
  hasCredentials: true,
};

const grants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});
const READ = 'integrations.connections.read';
const WRITE = 'integrations.connections.write';

const render = async () => renderToStaticMarkup((await ConnectionsPage()) as ReactElement);
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replaceAll('&#x27;', "'");
const count = (html: string, needle: string) => html.split(needle).length - 1;

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({
    accessToken: 't',
    orgKind: 'staff',
    roles: ['founder'],
  } as Session);
  api.listConnections.mockResolvedValue([conn()]);
  api.listAdapters.mockResolvedValue([adapter]);
});

describe('the connections page', () => {
  it('is titled for the tab and offers Add connection to a writer', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    const html = await render();

    expect(metadata.title).toBe('Connections · Business OS');
    expect(text(html)).toContain('Connections');
    expect(count(html, '>Add connection</button>')).toBe(1);
  });

  it('shows one card per connection with state, last success, last error and credentials', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listConnections.mockResolvedValue([
      conn(),
      conn({
        id: CID2,
        name: 'Signer',
        status: 'error',
        lastError: 'Provider answered 401',
        consecutiveFailures: 10,
        hasCredentials: true,
        lastOkAt: null,
      }),
      conn({ id: CID3, name: 'Old', status: 'disabled', config: { hidden: 'hidden-value' } }),
    ]);
    const html = await render();
    const words = text(html);

    for (const part of [
      'Echo test',
      'Service: echo',
      'Active',
      'Needs attention',
      'Disabled',
      'Provider answered 401',
      'Never',
      'Stored',
      '10',
    ]) {
      expect(words).toContain(part);
    }
    expect(html).toContain(`href="/settings/integrations/connections/${CID}"`);
    expect(html).toContain('aria-label="Test connection Signer"');
    expect(html).not.toContain('aria-label="Test connection Old"');
    expect(html).not.toContain('aria-label="Disable Old"');
    expect(html).not.toContain('hidden-value');
  });

  it('says there are no connections yet', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listConnections.mockResolvedValue([]);
    const html = await render();

    expect(text(html)).toContain('No connections yet');
  });

  it('shows an error instead of an empty list', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listConnections.mockRejectedValue(new ApiError(403, 'x', {}));
    const html = await render();

    expect(text(html)).toContain("You don't have permission to view connections.");
    expect(text(html)).not.toContain('No connections yet');
  });

  it('a reader sees no write button and the adapters are not read; write buttons sit in the phone-hidden wrapper', async () => {
    getMe.mockResolvedValue(grants(READ));
    const readerHtml = await render();
    expect(text(readerHtml)).toContain('Echo test');
    expect(readerHtml).not.toContain('Add connection');
    expect(readerHtml).not.toContain('Test connection');
    expect(readerHtml).not.toContain('>Disable<');
    expect(api.listAdapters).not.toHaveBeenCalled();

    getMe.mockResolvedValue(grants(READ, WRITE));
    const writerHtml = await render();
    // CSS modules in tests return the class key, so the wrapper carries "wideOnly".
    expect(writerHtml).toMatch(/<div class="[^"]*wideOnly[^"]*"><button[^>]*>Add connection</);
    expect(writerHtml).toMatch(
      /<div class="[^"]*wideOnly[^"]*"><div class="[^"]*rowActions[^"]*">/,
    );
  });

  it('sends a person without integrations.connections.read away', async () => {
    getMe.mockResolvedValue(grants('integrations.api_clients.read'));
    const error = await render().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message.startsWith('REDIRECT:')).toBe(true);
    expect((error as Error).message).not.toBe('REDIRECT:/settings/integrations/connections');
  });
});
