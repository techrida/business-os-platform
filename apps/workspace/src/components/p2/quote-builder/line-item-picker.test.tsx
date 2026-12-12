// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm } from '@/test/form-interactions';

import { LineItemPicker } from './line-item-picker';
import { newLine, type LineValues } from './model';

const action = vi.hoisted(() => vi.fn());
vi.mock('./actions', () => ({ lineFromItemAction: action }));
const id = '00000000-0000-4000-8000-000000000001';
const tax = '00000000-0000-4000-8000-000000000002';
const copied = {
  catalogItemId: id,
  description: 'Router',
  uom: 'pcs',
  unitPrice: '1250.00',
  taxCodeId: tax,
  hsCode: '8471',
  supplyKind: 'goods',
  unitCost: '900.00',
};
const current = (): LineValues =>
  JSON.parse(
    document.querySelector<HTMLOutputElement>('[data-testid="line-state"]')!.dataset.value!,
  ) as LineValues;
let unmount: (() => Promise<void>) | undefined;
const fetchItems = vi.fn<typeof fetch>();
function Host({ initial = newLine(tax) }: { initial?: LineValues }) {
  const [line, setLine] = useState(initial);
  return (
    <>
      <LineItemPicker
        currency="NPR"
        line={line}
        onPatch={(patch) => setLine((value) => ({ ...value, ...patch }))}
      />
      <output data-testid="line-state" data-value={JSON.stringify(line)} />
      <button>Elsewhere</button>
    </>
  );
}
async function mount(initial?: LineValues) {
  const host = await mountForm(<Host {...(initial ? { initial } : {})} />);
  unmount = host.unmount;
  return host;
}
const box = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
async function search(text = 'rou') {
  await act(() => Promise.resolve(box().focus()));
  await click(box());
  await fill(box(), text);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
}
async function pick() {
  const option = [...document.querySelectorAll('[role="option"]')].find((el) =>
    el.textContent?.includes('IT-1 Router'),
  );
  await click(option ?? null);
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('fetch', fetchItems);
  fetchItems.mockResolvedValue(
    Response.json({
      items: [
        {
          id,
          code: 'IT-1',
          name: 'Router',
          itemType: 'non_stock',
          tracking: 'none',
          unitCode: 'pcs',
        },
      ],
    }),
  );
  action.mockResolvedValue({ ok: true, line: copied });
});
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LineItemPicker', () => {
  it('U2 picking an item fills the line', async () => {
    await mount();
    await search();
    expect(fetchItems).toHaveBeenCalledWith(
      '/inventory/item-search?q=rou&only=sold',
      expect.objectContaining({ cache: 'no-store' }),
    );
    await pick();
    expect(current()).toMatchObject({
      catalogItemId: id,
      description: 'Router',
      uom: 'pcs',
      unitPrice: '1250.00',
      taxCodeId: tax,
      kind: 'goods',
      hsCode: '8471',
      unitCost: '900.00',
    });
    expect(document.body.textContent).not.toContain('900');
    expect(action).toHaveBeenCalledWith({ catalogItemId: id, currency: 'NPR' });
  });
  it('U3 typing without picking makes a free-text line', async () => {
    fetchItems.mockResolvedValue(Response.json({ items: [] }));
    await mount();
    await search('Site visit');
    expect(document.body.textContent).toContain(
      'No item found. Keep typing to add a free-text line.',
    );
    await act(() =>
      Promise.resolve(
        [...document.querySelectorAll('button')]
          .find((button) => button.textContent === 'Elsewhere')!
          .focus(),
      ),
    );
    expect(current().description).toBe('Site visit');
    expect(current().catalogItemId ?? null).toBeNull();
  });
  it('U4 clearing the box unlinks the item and keeps the values', async () => {
    await mount({
      ...newLine(tax),
      catalogItemId: id,
      description: 'Router',
      unitPrice: '1250.00',
    });
    await fill(box(), '');
    expect(current()).toMatchObject({
      catalogItemId: null,
      description: 'Router',
      unitPrice: '1250.00',
    });
  });
  it('U4 no price shows a note', async () => {
    action.mockResolvedValue({ ok: true, line: { ...copied, unitPrice: null } });
    await mount();
    await search();
    await pick();
    expect(current().unitPrice).toBe('');
    expect(document.body.textContent).toContain('This item has no price in NPR. Enter the rate.');
  });
  it('keeps the line when the item lookup is refused', async () => {
    action.mockResolvedValue({ ok: false, message: 'This catalogue item is retired.' });
    await mount();
    const before = { ...current() };
    await search();
    await pick();
    expect(current()).toEqual(before);
    expect(document.body.textContent).toContain('This catalogue item is retired.');
  });
  it('reports search failure and aborts the previous search', async () => {
    fetchItems.mockResolvedValue(Response.json({}, { status: 500 }));
    await mount();
    await search();
    expect(document.body.textContent).toContain('Search did not load. Try again.');
    const signal = fetchItems.mock.calls[0]![1]?.signal;
    await fill(box(), 'router');
    expect(signal?.aborted).toBe(true);
  });
});
