// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountForm, click } from '@/test/form-interactions';
import { StatementForm } from './statement-form';
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const id = '11111111-1111-4111-8111-111111111111';
const options = [{ value: id, label: 'Customer' }];
let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});
it('asks for a customer before it offers the download', async () => {
  mounted = await mountForm(
    <StatementForm customerOptions={options} customer="" today="2026-12-05" />,
  );
  expect(mounted.container.textContent).toContain('Pick a customer and a period.');
  expect(mounted.container.textContent).not.toContain('Download statement');
  expect(mounted.container.querySelector<HTMLInputElement>('input[name="from"]')?.value).toBe(
    '2026-09-07',
  );
  expect(mounted.container.querySelector<HTMLInputElement>('input[name="to"]')?.value).toBe(
    '2026-12-05',
  );
});
it('links the download to the chosen customer and period', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response('refused', { status: 503, headers: { 'content-type': 'text/plain' } }),
    );
  vi.stubGlobal('fetch', fetcher);
  mounted = await mountForm(
    <StatementForm customerOptions={options} customer={id} today="2026-12-05" />,
  );
  const button = [...mounted.container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Download statement',
  );
  await click(button ?? null);
  expect(fetcher).toHaveBeenCalledWith(
    `/receivables/statements/download?customer=${id}&from=2026-09-07&to=2026-12-05`,
    expect.anything(),
  );
  await mounted.unmount();
  mounted = await mountForm(
    <StatementForm customerOptions={null} customer="" today="2026-12-05" />,
  );
  expect(mounted.container.textContent).toContain(
    'Customers could not be loaded. Reload the page.',
  );
});
