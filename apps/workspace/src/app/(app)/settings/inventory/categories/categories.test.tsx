// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';
import { click, mountForm } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/inventory/categories',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['finance'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({ listCatalogCategories: vi.fn() }));
vi.mock('@/lib/api-catalogue', () => ({
  ...api,
  createCatalogCategory: vi.fn(),
  updateCatalogCategory: vi.fn(),
}));

const { default: CategoriesPage } = await import('./page');
const { CategoryDialog } = await import('./_components/category-dialog');

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
const render = async () => renderToStaticMarkup(await CategoriesPage());

const hardware = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'HW',
  name: 'Hardware',
  parentId: null,
  status: 'active',
  version: 1,
  itemCount: 0,
} as const;
const laptops = {
  id: '22222222-2222-4222-8222-222222222222',
  code: 'LAP',
  name: 'Laptops',
  parentId: hardware.id,
  status: 'active',
  version: 2,
  itemCount: 7,
} as const;

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  guard.requireSection.mockResolvedValue(session);
  api.listCatalogCategories.mockResolvedValue([hardware, laptops]);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

describe('the item categories page', () => {
  it('lists categories with item counts and opens Add category', async () => {
    const text = visible(await render());
    expect(guard.requireSection).toHaveBeenCalledWith('inventory-categories');
    for (const header of ['Code', 'Name', 'Items', 'Status']) expect(text).toContain(header);
    expect(text).toContain('Laptops In Hardware');
    expect(text).toContain(' 7 ');
    expect(text).toContain('Item categories');

    api.listCatalogCategories.mockResolvedValue([]);
    expect(visible(await render())).toContain('No categories yet');

    mounted = await mountForm(<CategoryDialog mode="create" categories={[hardware]} />);
    const open = Array.from(mounted.container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Add category',
    );
    await click(open ?? null);
    const dialog = document.querySelector('[role="dialog"]');
    const shown = dialog?.textContent ?? '';
    for (const label of ['Code', 'Name', 'Parent category', 'Save category']) {
      expect(shown).toContain(label);
    }
  });
});
