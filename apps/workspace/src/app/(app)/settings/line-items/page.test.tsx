import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const { can, load } = vi.hoisted(() => ({
  can: vi.fn((permission: string) => permission === 'settings.finance.write'),
  load: vi.fn().mockResolvedValue({ titles: [], hs: [], units: [], defaults: [], suggestions: [] }),
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(can) }));
vi.mock('@/lib/session', () => ({ getSession: () => Promise.resolve({ orgKind: 'staff' }) }));
vi.mock('@/lib/api-master-data', () => ({ loadCatalog: load }));
vi.mock('@/lib/api-admin', () => ({
  getSetting: () => Promise.resolve({ value: { mode: 'optional' }, version: null }),
}));
import Page from './page';
it('renders four catalogs and suggestions for an editor', async () => {
  const html = renderToStaticMarkup(await Page());
  for (const name of [
    'Titles',
    'HS codes',
    'Units',
    'Line-item defaults',
    'Suggestions',
    'No suggestions yet',
  ])
    expect(html).toContain(name);
});
it('checks section access before loading tenant data', async () => {
  load.mockClear();
  can.mockImplementation((permission) => permission === 'admin.users.read');
  expect(renderToStaticMarkup(await Page())).toContain('You don&#x27;t have access to Line items');
  expect(load).not.toHaveBeenCalled();
});
