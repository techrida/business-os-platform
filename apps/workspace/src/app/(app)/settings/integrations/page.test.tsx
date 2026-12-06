import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

// /settings/integrations opens the first Integrations page the person may see (names/platform/ui.md:373).

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const getMe =
  vi.fn<(token: string) => Promise<{ permissions?: { permission: string; scope: string }[] }>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  getMe: (session: { accessToken: string }) => getMe(session.accessToken),
}));

const { default: IntegrationsSectionPage } = await import('./page');

const grants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({
    accessToken: 't',
    orgKind: 'staff',
    roles: ['founder'],
  } as Session);
});

describe('the Integrations index', () => {
  it('sends a founder to API clients and a person without the keys to the denied page or elsewhere', async () => {
    getMe.mockResolvedValue(grants('integrations.api_clients.read'));
    await expect(IntegrationsSectionPage()).rejects.toThrow(
      'REDIRECT:/settings/integrations/api-clients',
    );

    getMe.mockResolvedValue(grants());
    await expect(IntegrationsSectionPage()).rejects.toThrow('REDIRECT:/settings/denied');
  });
});
