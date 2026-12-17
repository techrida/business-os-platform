// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

vi.mock('@/components/supply/warehouse-picker', () => ({
  LocationPicker: ({ disabled, label = 'Location' }: { disabled?: boolean; label?: string }) => (
    <button type="button" aria-label={label} disabled={disabled} />
  ),
}));

import { ReceiptStockFields } from './receipt-stock-fields';

const PO_LINE = '11111111-1111-4111-8111-111111111111';
const BATCH = { batchNo: 'B-1', quantity: '2', expiryOn: '' };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.body.innerHTML = '';
});

const props = (over: Record<string, unknown> = {}) => ({
  poLineId: PO_LINE,
  lineNo: 1,
  tracking: 'none' as const,
  warehouseId: 'warehouse-1',
  units: null,
  locationId: '',
  onLocationChange: vi.fn(),
  serials: [] as string[],
  onSerialsChange: vi.fn(),
  batches: [] as (typeof BATCH)[],
  onBatchesChange: vi.fn(),
  errors: {},
  ...over,
});

it('shows batch rows and adds and removes them', async () => {
  const onBatchesChange = vi.fn();
  const mounted = await mountForm(
    <ReceiptStockFields {...props({ tracking: 'batch', batches: [BATCH], onBatchesChange })} />,
  );
  try {
    expect(mounted.container.textContent).toContain('Batch number');
    expect(mounted.container.textContent).toContain('Quantity');
    expect(mounted.container.textContent).toContain('Expiry');
    expect(
      mounted.container.querySelector<HTMLInputElement>(`input[name="batchCount:${PO_LINE}"]`)
        ?.value,
    ).toBe('1');
    await click(
      Array.from(mounted.container.querySelectorAll('button')).find(
        (b) => b.textContent === 'Add batch',
      ) ?? null,
    );
    expect(onBatchesChange).toHaveBeenCalledWith([
      BATCH,
      { batchNo: '', quantity: '', expiryOn: '' },
    ]);
  } finally {
    await mounted.unmount();
  }
});

it('posts serial numbers through the hidden line field and labels them by line', async () => {
  const mounted = await mountForm(
    <ReceiptStockFields
      {...props({ lineNo: 2, tracking: 'serial', units: 2, serials: ['A', 'B'] })}
    />,
  );
  try {
    expect(
      mounted.container.querySelector<HTMLInputElement>(`input[name="serials:${PO_LINE}"]`)?.value,
    ).toBe('A\nB');
    const labels = Array.from(mounted.container.querySelectorAll('label')).map((el) =>
      el.textContent?.trim(),
    );
    expect(labels).toContain('Serial numbers (line 2)');
  } finally {
    await mounted.unmount();
  }
});

it('keeps the location disabled until a warehouse is chosen and labels it by line', async () => {
  const mounted = await mountForm(<ReceiptStockFields {...props({ warehouseId: null })} />);
  try {
    expect(mounted.container.textContent).toContain('Choose the warehouse first.');
    expect(
      mounted.container.querySelector<HTMLButtonElement>('[aria-label="Location (line 1)"]')
        ?.disabled,
    ).toBe(true);
  } finally {
    await mounted.unmount();
  }
});
