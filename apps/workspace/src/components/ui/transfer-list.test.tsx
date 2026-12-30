// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { click, fill, mountForm } from '@/test/form-interactions';

import { TransferList, type TransferListItem } from './transfer-list';

const ITEMS: TransferListItem[] = [
  { id: 'a', label: 'Steel pipe', detail: 'ITEM-1' },
  { id: 'b', label: 'Cement bag', detail: 'ITEM-2' },
  { id: 'c', label: 'Paint', detail: 'ITEM-3' },
];

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

let views: { unmount(): Promise<void> }[] = [];
afterEach(async () => {
  for (const view of views) await view.unmount();
  views = [];
});

function Harness({ initialVisible }: { initialVisible: string[] }) {
  const [visible, setVisible] = useState(ITEMS.filter((i) => initialVisible.includes(i.id)));
  const [available, setAvailable] = useState(ITEMS.filter((i) => !initialVisible.includes(i.id)));
  return (
    <TransferList
      available={available}
      visible={visible}
      onChange={(next) => {
        setAvailable(next.available);
        setVisible(next.visible);
      }}
    />
  );
}

async function mount(initialVisible: string[]) {
  const view = await mountForm(<Harness initialVisible={initialVisible} />);
  views.push(view);
  return view;
}

it('shows Available (N) and Visible (M) panels with a search box and center buttons', async () => {
  const { container } = await mount(['c']);
  expect(container.textContent).toContain('Available (2)');
  expect(container.textContent).toContain('Visible (1)');
  expect(container.querySelector('input[aria-label="Search available"]')).not.toBeNull();
  expect(container.querySelector('input[aria-label="Search visible"]')).not.toBeNull();
  const labels = [...container.querySelectorAll('[aria-label="Move items"] button')].map(
    (button) => button.textContent,
  );
  expect(labels).toEqual(['>>', '>', '<', '<<']);
});

it('moves the selected available item to visible with >, and back with <', async () => {
  const { container } = await mount([]);
  const boxes = [
    ...container.querySelectorAll<HTMLElement>('[aria-label="Available items"] [role="checkbox"]'),
  ];
  await click(boxes[0]!);
  const moveSelected = container.querySelector<HTMLButtonElement>(
    '[aria-label="Move selected items to visible"]',
  );
  expect(moveSelected?.disabled).toBe(false);
  await click(moveSelected);
  expect(container.textContent).toContain('Available (2)');
  expect(container.textContent).toContain('Visible (1)');
  expect(container.querySelector('[aria-label="Visible items"]')?.textContent).toContain(
    'Steel pipe',
  );

  await click(container.querySelector('[aria-label="Visible items"] [role="checkbox"]'));
  await click(container.querySelector('[aria-label="Move selected items to available"]'));
  expect(container.textContent).toContain('Visible (0)');
  expect(container.textContent).toContain('Available (3)');
});

it('moves all items with >> and <<, and filters each panel by its own search', async () => {
  const { container } = await mount(['c']);
  await fill(container.querySelector('input[aria-label="Search available"]'), 'cement');
  expect(container.querySelector('[aria-label="Available items"]')?.textContent).toContain(
    'Cement bag',
  );
  expect(container.querySelector('[aria-label="Available items"]')?.textContent).not.toContain(
    'Steel pipe',
  );

  await click(container.querySelector('[aria-label="Move all available items to visible"]'));
  expect(container.textContent).toContain('Available (0)');
  expect(container.textContent).toContain('Visible (3)');
  await click(container.querySelector('[aria-label="Move all visible items to available"]'));
  expect(container.textContent).toContain('Visible (0)');
  expect(container.textContent).toContain('Available (3)');
});
