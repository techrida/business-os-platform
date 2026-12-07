// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { choose, mountForm } from '@/test/form-interactions';

import { AgingFilters, type AgingFiltersProps } from './aging-filters';

let params = new URLSearchParams();
const router = { push: vi.fn(), replace: vi.fn() };

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/receivables/aging',
  useSearchParams: () => params,
}));

let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  router.push.mockReset();
  router.replace.mockReset();
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

const CUSTOMER_ID = '33333333-3333-4333-8333-333333333333';

const show = (url: string, over: Partial<AgingFiltersProps> = {}) => {
  params = new URLSearchParams(url);
  return mountForm(
    <AgingFilters
      groupBy="customer"
      asOf=""
      maxAsOf="2026-12-06"
      customer=""
      currency=""
      customerOptions={[{ value: CUSTOMER_ID, label: 'Himalayan Traders' }]}
      {...over}
    />,
  );
};

/** The form field a control submits: a hidden input for a Select, a native date input for the DatePicker. */
const field = (name: string) => mounted.container.querySelector(`input[name="${name}"]`);
const buttons = () =>
  Array.from(mounted.container.querySelectorAll('button')).map((b) => b.textContent?.trim());

it('has the group-by, as-of, customer and currency controls and no Apply button', async () => {
  // A DatePicker submits its field only while it holds a day, so the as-of day is set here.
  mounted = await show('asOf=2026-11-01', { asOf: '2026-11-01' });
  for (const name of ['groupBy', 'asOf', 'customer', 'currency']) {
    expect(field(name), name).not.toBeNull();
  }
  expect(buttons()).not.toContain('Apply');
  await mounted.unmount();
  mounted = await show('', { customerOptions: null });
  expect(field('customer')).toBeNull();
  expect(field('currency')).not.toBeNull();
});

it('writes the group-by choice to the URL and drops the page', async () => {
  mounted = await show('page=3');
  await choose(mounted.container, 'groupBy', 'Project');
  expect(router.push).toHaveBeenLastCalledWith('/receivables/aging?groupBy=project', {
    scroll: false,
  });
});
