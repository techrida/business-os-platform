// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { choose, mountForm } from '@/test/form-interactions';

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/payables/due',
  useSearchParams: () => new URLSearchParams('page=3&rows=50&projectId=project'),
}));
import { ReportFilters } from './report-filters';
let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
});
afterEach(async () => {
  await mounted?.unmount();
});
it('vendor and currency changes apply to the URL immediately and preserve the other filters', async () => {
  mounted = await mountForm(
    <ReportFilters
      dates={[{ name: 'dueFrom', label: 'Due from (AD)', value: '2026-11-01' }]}
      currency=""
      vendors={[{ id: 'v', name: 'Vendor One' }]}
      preserve={{ rows: '50' }}
    />,
  );
  await choose(mounted.container, 'vendorId', 'Vendor One');
  await choose(mounted.container, 'currency', 'NPR');
  const target = new URL(router.push.mock.calls.at(-1)![0] as string, 'https://workspace.test');
  expect(Object.fromEntries(target.searchParams)).toMatchObject({
    vendorId: 'v',
    currency: 'NPR',
    projectId: 'project',
    rows: '50',
  });
  expect(target.searchParams.has('page')).toBe(false);
  expect(mounted.container.querySelector('form')!.method).toBe('get');
  expect(mounted.container.textContent).not.toContain('Show bills');
});
