// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm, settle } from '@/test/form-interactions';

import {
  __resetWarehouseOptionsForTests,
  LocationPicker,
  WarehousePicker,
} from './warehouse-picker';

const OPTIONS = {
  warehouses: [
    {
      id: 'w-main',
      code: 'MAIN',
      name: 'Main',
      isDefault: true,
      locations: [
        { id: 'l-main', code: 'MAIN', name: 'Main', kind: 'storage' },
        { id: 'l-q', code: 'QUARANTINE', name: 'Quarantine', kind: 'quarantine' },
      ],
    },
    {
      id: 'w-two',
      code: 'WH2',
      name: 'Two',
      isDefault: false,
      locations: [{ id: 'l-s1', code: 'S1', name: 'Shelf', kind: 'storage' }],
    },
  ],
};

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  __resetWarehouseOptionsForTests();
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => Promise.resolve(Response.json(OPTIONS)));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

/** Opens the box and reads its option labels. */
async function optionLabels(container: HTMLElement): Promise<string[]> {
  await click(container.querySelector('button'));
  const labels = Array.from(document.querySelectorAll('[role="option"]')).map(
    (el) => el.textContent?.trim() ?? '',
  );
  return labels;
}

/** Unmounts the last box and clears any list it left in the body. */
async function reset() {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
}

async function mount(node: ReactNode) {
  mounted = await mountForm(<form>{node}</form>);
  await settle();
  await settle();
  return mounted.container;
}

const isDisabled = (container: HTMLElement) => {
  const button = container.querySelector('button')!;
  return button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true';
};

describe('WarehousePicker and LocationPicker', () => {
  it('lists warehouses, then the storage locations of the chosen one', async () => {
    const onChange = vi.fn();
    const container = await mount(
      <WarehousePicker name="warehouseId" value={null} onChange={onChange} />,
    );
    expect(fetchMock).toHaveBeenCalledWith('/inventory/warehouse-options', { cache: 'no-store' });
    expect(await optionLabels(container)).toEqual([
      'Choose a warehouse',
      'MAIN Main (default)',
      'WH2 Two',
    ]);
    const two = Array.from(document.querySelectorAll('[role="option"]')).find(
      (el) => el.textContent?.trim() === 'WH2 Two',
    );
    await click(two ?? null);
    expect(onChange).toHaveBeenCalledWith('w-two');
    await reset();

    const storage = await mount(
      <LocationPicker name="locationId" warehouseId="w-main" value={null} onChange={vi.fn()} />,
    );
    expect(await optionLabels(storage)).toEqual(['Choose a location', 'MAIN Main']);
    await reset();

    const namedLocation = await mount(
      <LocationPicker
        name="fromLocationId"
        warehouseId="w-main"
        value={null}
        onChange={vi.fn()}
        label="From location"
      />,
    );
    expect(namedLocation.querySelector('button')?.getAttribute('aria-label')).toBe('From location');
    await reset();

    const quarantine = await mount(
      <LocationPicker
        name="locationId"
        warehouseId="w-main"
        value={null}
        onChange={vi.fn()}
        kinds={['quarantine']}
      />,
    );
    expect(await optionLabels(quarantine)).toEqual(['Choose a location', 'QUARANTINE Quarantine']);
    await reset();

    const none = await mount(
      <LocationPicker name="locationId" warehouseId={null} value={null} onChange={vi.fn()} />,
    );
    expect(isDisabled(none)).toBe(true);
    await reset();

    __resetWarehouseOptionsForTests();
    fetchMock.mockImplementation(() => Promise.resolve(new Response('no', { status: 500 })));
    const failed = await mount(
      <WarehousePicker name="warehouseId" value={null} onChange={vi.fn()} />,
    );
    expect(failed.textContent).toContain('Warehouses did not load');
    expect(isDisabled(failed)).toBe(true);
  });
});
