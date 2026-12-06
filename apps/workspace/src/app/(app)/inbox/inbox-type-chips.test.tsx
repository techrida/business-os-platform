// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import { InboxTypeChips } from './inbox-type-chips';

let params = new URLSearchParams();
const router = { push: vi.fn(), replace: vi.fn() };

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/inbox',
  useSearchParams: () => params,
}));

const chips = [
  { chip: 'Purchases', count: 3, documentTypes: ['purchase_request', 'po_amendment'] },
  { chip: 'Memos', count: 1, documentTypes: ['test_memo'] },
];

let mounted: Awaited<ReturnType<typeof mountForm>>;

async function mount(url: string, selected: string[] = []) {
  params = new URLSearchParams(url);
  mounted = await mountForm(<InboxTypeChips chips={chips} total={4} selected={selected} />);
}

const button = (label: string) =>
  Array.from(mounted.container.querySelectorAll('button')).find(
    (b) => b.textContent === label,
  )!;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  router.push.mockClear();
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

describe('InboxTypeChips filters through the URL and marks the chosen chip', () => {
  it('draws All and one button per chip, All pressed when nothing is chosen', async () => {
    await mount('q=fuel&rows=50&page=2&decided=approve');
    expect(Array.from(mounted.container.querySelectorAll('button')).map((b) => b.textContent)).toEqual([
      'All 4',
      'Purchases 3',
      'Memos 1',
    ]);
    expect(button('All 4').getAttribute('aria-pressed')).toBe('true');
    expect(button('Purchases 3').getAttribute('aria-pressed')).toBe('false');
  });

  it('a chip sets every type it stands for and drops page and decided', async () => {
    await mount('q=fuel&rows=50&page=2&decided=approve');
    await click(button('Purchases 3'));
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith(
      '/inbox?q=fuel&rows=50&documentType=purchase_request&documentType=po_amendment',
      { scroll: false },
    );
  });

  it('marks the chip whose types are chosen, in any order', async () => {
    await mount('documentType=po_amendment&documentType=purchase_request', [
      'po_amendment',
      'purchase_request',
    ]);
    expect(button('Purchases 3').getAttribute('aria-pressed')).toBe('true');
    expect(button('All 4').getAttribute('aria-pressed')).toBe('false');
  });

  it('All clears the type filter', async () => {
    await mount('documentType=test_memo&rows=50', ['test_memo']);
    await click(button('All 4'));
    expect(router.push).toHaveBeenCalledWith('/inbox?rows=50', { scroll: false });
  });

  it('names the group', async () => {
    await mount('');
    expect(mounted.container.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(
      'Request types',
    );
  });
});
