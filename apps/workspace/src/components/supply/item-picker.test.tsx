// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PICK_SEARCH_DELAY_MS } from '@/app/(app)/procurement/pick-existing';
import {
  listedOptions,
  pickBox,
  pickByTyping,
} from '@/app/(app)/procurement/pick-existing.test-helpers';
import { fill, mountForm } from '@/test/form-interactions';

import { ItemPicker, type ItemPickerOption, type ItemPickerProps } from './item-picker';

const LAPTOP: ItemPickerOption = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'LAP-01',
  name: 'Laptop',
  itemType: 'stock',
  tracking: 'serial',
  unitCode: 'pcs',
};

const fetchMock = vi.fn<typeof fetch>();
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => Promise.resolve(Response.json({ items: [LAPTOP] })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

function Host(
  props: Omit<ItemPickerProps, 'name' | 'value' | 'onChange'> & {
    onChange: ItemPickerProps['onChange'];
  },
) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <form>
      <ItemPicker
        {...props}
        name="itemId"
        value={value}
        onChange={(id, item) => {
          setValue(id);
          props.onChange(id, item);
        }}
      />
    </form>
  );
}

/** The URL the picker asked, as the string it passed to fetch. */
const askedUrl = (call: number): string => {
  const input = fetchMock.mock.calls[call]?.[0];
  return typeof input === 'string' ? input : '';
};

const waitPastDelay = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, PICK_SEARCH_DELAY_MS + 50)));

describe('ItemPicker', () => {
  it('searches as you type and hands back the chosen item', async () => {
    const onChange = vi.fn();
    mounted = await mountForm(<Host only="stock" onChange={onChange} />);
    const { container } = mounted;
    expect(container.querySelector('label')?.textContent).toContain('Item');

    await fill(pickBox(container, 'itemId'), 'lap');
    await waitPastDelay();
    const url = askedUrl(0);
    expect(url).toContain('/inventory/item-search?q=lap');
    expect(url).toContain('only=stock');
    expect(listedOptions()).toEqual(['LAP-01 Laptoppcs']);

    await pickByTyping(container, 'itemId', 'lap', 'LAP-01 Laptop');
    expect(onChange).toHaveBeenLastCalledWith(LAPTOP.id, LAPTOP);
    expect(new FormData(container.querySelector('form')!).get('itemId')).toBe(LAPTOP.id);
  });

  it('asks without a filter when none is given, uses the label it is handed, and clears to null', async () => {
    const onChange = vi.fn();
    mounted = await mountForm(<Host label="Product" onChange={onChange} />);
    const { container } = mounted;
    expect(container.querySelector('label')?.textContent).toContain('Product');

    await fill(pickBox(container, 'itemId'), 'lap');
    await waitPastDelay();
    expect(askedUrl(0)).not.toContain('only=');

    await pickByTyping(container, 'itemId', 'lap', 'LAP-01 Laptop');
    await fill(pickBox(container, 'itemId'), 'LAP-01 Lapto');
    expect(onChange).toHaveBeenLastCalledWith(null, null);
  });
});
