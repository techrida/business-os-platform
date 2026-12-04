import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/users',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const getMe = vi.fn<() => Promise<unknown>>();
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  getMe: () => getMe(),
}));
const getSetting = vi.fn<(...args: unknown[]) => Promise<unknown>>();
vi.mock('@/lib/api-admin', () => ({
  getSetting: (...args: unknown[]) => getSetting(...args),
  listUsers: vi.fn(() => Promise.resolve({ items: [], nextPage: null, total: 0 })),
  summarizeUsers: vi.fn(() =>
    Promise.resolve({
      total: 0,
      active: 0,
      invited: 0,
      deactivated: 0,
      departments: [],
      canChangeStatus: false,
      flagged: 0,
    }),
  ),
}));

const { default: UsersPage } = await import('./page');

const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const live = (...permissions: string[]) => ({
  id: '00000000-0000-4000-8000-000000000011',
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});

async function render(): Promise<string> {
  return renderToStaticMarkup(await UsersPage({ searchParams: Promise.resolve({}) }));
}

beforeEach(() => {
  getSession.mockReset().mockResolvedValue(session);
  getMe.mockReset();
  getSetting.mockReset().mockResolvedValue({ value: false, version: 2 });
});

describe('Users settings: the profile toggle', () => {
  it('shows the toggle, with its saved value, to someone who may change settings', async () => {
    getMe.mockResolvedValue(live('admin.users.read', 'admin.settings.write'));
    const html = await render();
    expect(getSetting).toHaveBeenCalledWith(session, 'users.self_profile_edit');
    expect(html).toContain('Allow people to change their picture and name');
    expect(html).toMatch(/role="checkbox"[^>]*aria-checked="false"/);
  });

  it('adds no alert to the page while nothing is wrong (e2e list-filters: no role="alert" in main)', async () => {
    getMe.mockResolvedValue(live('admin.users.read', 'admin.settings.write'));
    const html = await render();
    expect(html).toContain('Allow people to change their picture and name');
    expect(html).not.toContain('role="alert"');
  });

  it('leaves it out, without reading it, for someone who only manages users', async () => {
    getMe.mockResolvedValue(live('admin.users.read', 'admin.users.invite'));
    const html = await render();
    expect(getSetting).not.toHaveBeenCalled();
    expect(html).not.toContain('Allow people to change their picture and name');
  });
});
