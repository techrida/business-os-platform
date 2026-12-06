// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { IntendedInvoicesField, type IntendedInvoiceOption } from './intended-invoices-field';

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

let views: { unmount(): Promise<void> }[] = [];
// The mount helper of components/ui/checkbox.test.tsx, copied: the portal has no shared test directory.
async function mount(node: ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(() => Promise.resolve(root.render(node)));
  views.push({
    async unmount() {
      await act(() => Promise.resolve(root.unmount()));
      container.remove();
    },
  });
  return container;
}
afterEach(async () => {
  for (const view of views) await view.unmount();
  views = [];
});

const OPTIONS: IntendedInvoiceOption[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    number: 'INV-1',
    currency: 'NPR',
    openAmount: '100.00',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    number: 'INV-2',
    currency: 'NPR',
    openAmount: '250.00',
  },
];
const money = (amount: string, currency: string) => `${currency} ${amount}`;

it('lists the open invoices with the one the customer came from ticked', async () => {
  const container = await mount(
    <form>
      <IntendedInvoicesField options={OPTIONS} initialId={OPTIONS[1]!.id} money={money} />
    </form>,
  );
  expect(container.querySelector('legend')?.textContent).toBe('This payment is for');
  const boxes = [...container.querySelectorAll<HTMLElement>('[role="checkbox"]')];
  expect(boxes).toHaveLength(2);
  expect(boxes.map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'true']);
  expect(container.textContent).toContain('INV-2 · NPR 250.00 open');
  const form = container.querySelector('form')!;
  expect(new FormData(form).getAll('intendedInvoiceId')).toEqual([OPTIONS[1]!.id]);
});

it('keeps what the customer ticked when the form resets after a refused submit', async () => {
  const container = await mount(
    <form>
      <IntendedInvoicesField options={OPTIONS} initialId={OPTIONS[1]!.id} money={money} />
    </form>,
  );
  const form = container.querySelector('form')!;
  const [first, second] = [...container.querySelectorAll<HTMLElement>('[role="checkbox"]')];
  await act(() => Promise.resolve(first!.click()));
  await act(() => Promise.resolve(second!.click()));
  // React 19 resets a form after its action returns; the checkbox resyncs on the next task.
  await act(async () => {
    form.reset();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(new FormData(form).getAll('intendedInvoiceId')).toEqual([OPTIONS[0]!.id]);
});

it('shows nothing when there is no open invoice', async () => {
  const container = await mount(<IntendedInvoicesField options={[]} money={money} />);
  expect(container.innerHTML).toBe('');
});
