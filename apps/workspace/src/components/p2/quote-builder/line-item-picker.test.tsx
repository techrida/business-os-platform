// @vitest-environment jsdom
// The item field of the quotation line dialog (C13): a server search over the catalogue, a pick that fills the line
// from the API's answer, and typing without picking that makes a free-text line. Cost never reaches the screen.
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm, typeKeys } from '@/test/form-interactions';

import { LineItemPicker } from './line-item-picker';
import type { LineValues } from './model';

const actions = vi.hoisted(() => ({ lineFromItemAction: vi.fn() }));
vi.mock('./actions', () => actions);

const ITEM = '66666666-6666-4666-8666-666666666666';
const TAX = '33333333-3333-4333-8333-333333333333';

const emptyLine = (): LineValues => ({
  key: 'line-1',
  description: '',
  uom: '',
  quantity: '1',
  unitPrice: '',
  taxCodeId: '',
});

const itemLine = (): LineValues => ({
  ...emptyLine(),
  catalogItemId: ITEM,
  description: 'Router',
  uom: 'pcs',
  quantity: '2',
  unitPrice: '1250.00',
  taxCodeId: TAX,
});

function Host({ initial }: { initial: LineValues }) {
  const [line, setLine] = useState(initial);
  return (
    <div>
      <LineItemPicker
        currency="NPR"
        line={line}
        onPatch={(patch) => setLine((current) => ({ ...current, ...patch }))}
      />
      {/* The state rides in an attribute, so the text assertions below see only what the picker paints. */}
      <output data-testid="line" data-line={JSON.stringify(line)} />
    </div>
  );
}

const input = () => document.querySelector<HTMLInputElement>('input[role="combobox"]');
const line = () =>
  JSON.parse(
    document.querySelector('[data-testid="line"]')?.getAttribute('data-line') ?? '{}',
  ) as LineValues;

/** Answers a search with `items`, the shape the item-search BFF route returns. */
const search = (items: readonly unknown[]) =>
  vi.fn(async () => ({ ok: true, json: async () => ({ items }) }));

const router = {
  id: ITEM,
  code: 'IT-1',
  name: 'Router',
  itemType: 'non_stock',
  tracking: 'none',
  unitCode: 'pcs',
};

/** Lets the search debounce (250 ms) and its promise run inside act. */
const waitForSearch = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('LineItemPicker', () => {
  it('picking an item fills the line', async () => {
    vi.stubGlobal('fetch', search([router]));
    actions.lineFromItemAction.mockResolvedValue({
      ok: true,
      line: {
        catalogItemId: ITEM,
        description: 'Router',
        uom: 'pcs',
        unitPrice: '1250.00',
        taxCodeId: TAX,
        hsCode: null,
        supplyKind: 'goods',
        unitCost: '900.00',
      },
    });
    const view = await mountForm(<Host initial={emptyLine()} />);
    await typeKeys(input(), 'rou');
    await waitForSearch();
    const option = [...document.querySelectorAll('[role="option"]')].find((row) =>
      row.textContent?.includes('IT-1 Router'),
    );
    await click(option ?? null);
    await waitForSearch();

    expect(actions.lineFromItemAction).toHaveBeenCalledWith({
      catalogItemId: ITEM,
      currency: 'NPR',
    });
    expect(line()).toMatchObject({
      catalogItemId: ITEM,
      description: 'Router',
      uom: 'pcs',
      unitPrice: '1250.00',
      taxCodeId: TAX,
      kind: 'goods',
      unitCost: '900.00',
    });
    // The cost is hidden: it is copied to the line but never painted.
    expect(document.body.textContent).not.toContain('900');
    await view.unmount();
  });

  it('typing without picking makes a free-text line', async () => {
    vi.stubGlobal('fetch', search([]));
    const view = await mountForm(<Host initial={emptyLine()} />);
    await typeKeys(input(), 'Site visit');
    await waitForSearch();
    expect(document.body.textContent).toContain(
      'No item found. Keep typing to add a free-text line.',
    );
    await act(() => {
      input()?.blur();
      return Promise.resolve();
    });
    await waitForSearch();
    expect(line()).toMatchObject({ description: 'Site visit' });
    expect(line().catalogItemId ?? null).toBeNull();
    await view.unmount();
  });

  it('clearing the box unlinks the item and keeps the values; no price shows a note', async () => {
    vi.stubGlobal('fetch', search([]));
    const first = await mountForm(<Host initial={itemLine()} />);
    await fill(input(), '');
    await waitForSearch();
    expect(line()).toMatchObject({ catalogItemId: null, unitPrice: '1250.00' });
    await first.unmount();

    vi.stubGlobal('fetch', search([router]));
    actions.lineFromItemAction.mockResolvedValue({
      ok: true,
      line: {
        catalogItemId: ITEM,
        description: 'Router',
        uom: 'pcs',
        unitPrice: null,
        taxCodeId: TAX,
        hsCode: null,
        supplyKind: 'goods',
        unitCost: null,
      },
    });
    const second = await mountForm(<Host initial={emptyLine()} />);
    await typeKeys(input(), 'rou');
    await waitForSearch();
    const option = [...document.querySelectorAll('[role="option"]')].find((row) =>
      row.textContent?.includes('IT-1 Router'),
    );
    await click(option ?? null);
    await waitForSearch();
    expect(document.body.textContent).toContain('This item has no price in NPR. Enter the rate.');
    await second.unmount();
  });
});
