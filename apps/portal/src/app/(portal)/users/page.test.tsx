import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';

const api = vi.hoisted(() => ({
  session: vi.fn(),
  users: vi.fn(),
  me: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(path);
  },
}));
vi.mock('@/lib/session', () => ({ getSession: api.session }));
vi.mock('@/lib/api-projects', () => ({ listPortalCompanyUsers: api.users }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  getMe: api.me,
}));
vi.mock('@/lib/portal-display', () => ({ getPortalDisplay: () => DEFAULT_PORTAL_DISPLAY }));

import UsersPage from './page';

beforeEach(() => {
  vi.clearAllMocks();
  api.session.mockResolvedValue({ orgKind: 'customer', roles: ['customer_admin'] });
  api.users.mockResolvedValue([
    {
      id: 'own',
      displayName: 'Raya',
      email: 'raya@example.test',
      role: 'customer_admin',
      status: 'active',
      invitedAt: null,
      lastLoginAt: null,
    },
  ]);
  api.me.mockResolvedValue({ id: 'own' });
});
it('renders the company users and identifies the signed-in administrator', async () => {
  const html = renderToStaticMarkup(await UsersPage());
  expect(html).toContain('Company users');
  expect(html).toContain('Raya');
  expect(html).toContain('>You<');
});
it('renders the list when identity lookup is unavailable', async () => {
  api.me.mockRejectedValue(new Error());
  const html = renderToStaticMarkup(await UsersPage());
  expect(html).toContain('Raya');
  expect(html).not.toContain('>You<');
});
it.each([
  [null, '/auth/login?returnTo=%2Fusers'],
  [{ orgKind: 'customer', roles: ['customer_user'] }, '/no-access'],
])('guards the route before loading the user list', async (session, path) => {
  api.session.mockResolvedValue(session);
  await expect(UsersPage()).rejects.toThrow(String(path));
  expect(api.users).not.toHaveBeenCalled();
});
it.each([
  [403, '/no-access'],
  [401, '/auth/login?returnTo=%2Fusers'],
] as const)('redirects for a %s list response', async (status, path) => {
  api.users.mockRejectedValue(new ApiError(status, 'Refused'));
  await expect(UsersPage()).rejects.toThrow(path);
});
it.each([
  [['customer_admin'], ['portal.users.manage'], true],
  [['customer_admin'], [], false],
  [['customer_user'], ['portal.users.manage'], false],
])('opens for %j holding %j only with both role and grant', async (roles, held, opens) => {
  api.session.mockResolvedValue({ orgKind: 'customer', roles });
  api.me.mockResolvedValue({
    id: 'own',
    permissions: held.map((permission) => ({ permission, scope: 'customer_org' })),
  });
  if (opens) {
    expect(renderToStaticMarkup(await UsersPage())).toContain('Company users');
  } else {
    await expect(UsersPage()).rejects.toThrow('/no-access');
    expect(api.users).not.toHaveBeenCalled();
  }
});
