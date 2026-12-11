// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm, settle } from '@/test/form-interactions';

import { StatementForm } from './statement-form';

const CUSTOMER = '11111111-1111-4111-8111-111111111111';
const OPTIONS = [
  { value: CUSTOMER, label: 'Himalayan Traders' },
  { value: '22222222-2222-4222-8222-222222222222', label: 'Acme' },
];

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

const field = (name: string) =>
  mounted?.container.querySelector<HTMLInputElement>(`input[name="${name}"]`) ?? null;
const button = (label: string) =>
  Array.from(mounted?.container.querySelectorAll('button') ?? []).find(
    (element) => element.textContent?.trim() === label,
  ) ?? null;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  URL.createObjectURL = vi.fn(() => 'blob:statement');
  URL.revokeObjectURL = vi.fn();
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('asks for a customer before it offers the download', async () => {
  mounted = await mountForm(
    <StatementForm customerOptions={OPTIONS} customer="" today="2026-12-05" />,
  );
  expect(mounted.container.textContent).toContain('Pick a customer and a period.');
  expect(button('Download statement')).toBeNull();
  expect(field('from')?.value).toBe('2026-09-07');
  expect(field('to')?.value).toBe('2026-12-05');
});

it('links the download to the chosen customer and period', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      }),
    );
  vi.stubGlobal('fetch', fetchMock);
  mounted = await mountForm(
    <StatementForm customerOptions={OPTIONS} customer={CUSTOMER} today="2026-12-05" />,
  );
  await click(button('Download statement'));
  await settle();
  expect(fetchMock).toHaveBeenCalledWith(
    `/receivables/statements/download?customer=${CUSTOMER}&from=2026-09-07&to=2026-12-05`,
    expect.anything(),
  );

  mounted = await mountForm(
    <StatementForm customerOptions={null} customer="" today="2026-12-05" />,
  );
  expect(mounted.container.textContent).toContain('Customers could not be loaded. Reload the page.');
});
