import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SETTINGS_GROUPS, canOpenSection, settingsSection } from '@/lib/settings-nav';
import { stubApi, textOf } from '@/test/api-fetch-stub';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/settings/cost-centres',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const session = { accessToken: 'tok', orgKind: 'staff', roles: ['founder'], userId: 'founder-1' };
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../guard', () => guard);
vi.mock('./actions', () => ({
  createCostCentreAction: vi.fn(),
  renameCostCentreAction: vi.fn(),
  changeCostCentreActiveAction: vi.fn(),
}));

const { default: CostCentresPage, metadata } = await import('./page');

const ACTIVE = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'OPS',
  name: 'Operations',
  active: true,
};
const INACTIVE = {
  id: '22222222-2222-4222-8222-222222222222',
  code: 'OLD',
  name: 'Old stores',
  active: false,
};

let rows: unknown[] = [ACTIVE];
beforeEach(() => {
  rows = [ACTIVE];
  guard.requireSection.mockResolvedValue(session);
  stubApi(() => ({ '/v1/cost-centers': rows }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const render = async () => renderToStaticMarkup(await CostCentresPage());
// React escapes an apostrophe in text as &#x27;; the checks read the text a person sees.
const plain = (html: string) => textOf(html).replaceAll('&#x27;', "'");

describe('cost centres page', () => {
  it('is titled for the browser tab, checks the section and offers New cost centre', async () => {
    const html = await render();

    expect(metadata.title).toBe('Cost centres · Business OS');
    expect(guard.requireSection).toHaveBeenCalledWith('cost-centres');
    expect(textOf(html)).toContain('Cost centres');
    expect(textOf(html)).toContain('New cost centre');
  });

  it('lists active cost centres with code, name, Active, Rename and Deactivate', async () => {
    const html = await render();
    const text = textOf(html);

    for (const word of ['OPS', 'Operations', 'Active', 'Rename', 'Deactivate']) {
      expect(text).toContain(word);
    }
    expect(html).toContain('aria-label="Rename OPS Operations"');
    expect(html).toContain('aria-label="Deactivate OPS Operations"');
  });

  it('puts inactive cost centres under Inactive with Activate and no Rename', async () => {
    rows = [ACTIVE, INACTIVE];
    const html = await render();

    expect(textOf(html)).toContain('Inactive');
    expect(html).toContain('aria-label="Activate OLD Old stores"');
    expect(html).not.toContain('aria-label="Rename OLD Old stores"');
    expect(html).not.toContain('aria-label="Deactivate OLD Old stores"');
  });

  it('says there are no cost centres yet when the list is empty', async () => {
    rows = [];
    const html = await render();

    expect(textOf(html)).toContain('No cost centres yet');
  });

  it('shows an error instead of an empty list when the list cannot be read', async () => {
    stubApi(() => ({}));
    const html = await render();

    expect(plain(html)).toContain("You don't have permission to view cost centres.");
    expect(plain(html)).not.toContain('No cost centres yet');
  });

  it('the menu entry is ready, sits in Finance and opens only with admin.settings.write', () => {
    const entry = settingsSection('cost-centres');

    expect(entry).toMatchObject({
      label: 'Cost centres',
      href: '/settings/cost-centres',
      ready: true,
      permission: 'admin.settings.write',
    });
    const finance = SETTINGS_GROUPS.find((group) => group.id === 'finance');
    expect(finance?.sections.some((s) => s.id === 'cost-centres')).toBe(true);
    expect(canOpenSection(entry, (p) => p === 'admin.settings.write')).toBe(true);
    expect(canOpenSection(entry, (p) => p === 'settings.finance.write')).toBe(false);
  });
});
