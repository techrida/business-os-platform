// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import { CappedList } from './capped-list';

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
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
  mounted = undefined;
  document.body.innerHTML = '';
});

const items = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ key: `k${i + 1}`, content: `Item ${i + 1}` }));

const texts = (root: ParentNode) =>
  Array.from(root.querySelectorAll('li')).map((li) => li.textContent);
const viewAll = () =>
  Array.from(document.querySelectorAll('button')).find((b) =>
    b.textContent?.startsWith('View all'),
  ) ?? null;

async function mount(count: number, limit = 3) {
  mounted = await mountForm(
    <CappedList items={items(count)} limit={limit} title="Earlier promises" />,
  );
  return mounted.container;
}

describe('CappedList', () => {
  it('shows the first items up to the limit and opens every item in a dialog from View all', async () => {
    const list = await mount(5);
    expect(texts(list)).toEqual(['Item 1', 'Item 2', 'Item 3']);
    expect(viewAll()?.textContent).toBe('View all (5)');

    await click(viewAll());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Earlier promises');
    expect(texts(dialog as Element)).toEqual(['Item 1', 'Item 2', 'Item 3', 'Item 4', 'Item 5']);
    // The dialog's only action is Close, in its fixed footer (UIP-DLG-001).
    expect(
      Array.from(dialog?.querySelectorAll('footer button') ?? []).map((b) => b.textContent),
    ).toEqual(['Close']);
  });

  it('offers no View all when every item fits', async () => {
    const list = await mount(3);
    expect(texts(list)).toEqual(['Item 1', 'Item 2', 'Item 3']);
    expect(viewAll()).toBeNull();
  });

  it('offers View all one item past the limit', async () => {
    const list = await mount(4);
    expect(texts(list)).toHaveLength(3);
    expect(viewAll()?.textContent).toBe('View all (4)');
  });

  it('renders nothing for an empty list', async () => {
    const list = await mount(0);
    expect(list.innerHTML).toBe('');
  });
});
