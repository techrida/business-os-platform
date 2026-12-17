// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocked = vi.hoisted(() => ({
  create: vi.fn(),
  reserve: vi.fn(),
  release:
    vi.fn<(id: string, expectedVersion: number, idempotencyKey: string) => Promise<unknown>>(),
  cancel:
    vi.fn<
      (
        id: string,
        expectedVersion: number,
        reason: string,
        idempotencyKey: string,
      ) => Promise<unknown>
    >(),
  refresh: vi.fn(),
}));

vi.mock('@/components/p2/quotations/action-dialog', () => ({
  useFocusOnProblem: vi.fn(),
}));
vi.mock('@/components/ui/field', () => ({
  Field: ({
    label,
    children,
  }: {
    label: string;
    children: (props: { id: string }) => React.ReactNode;
  }) => (
    <label>
      {label}
      {children({ id: label })}
    </label>
  ),
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Textarea: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...props} />,
}));
vi.mock('@/components/ui/select', () => ({
  Select: ({
    options,
    ...props
  }: {
    options: { value: string; label: string }[];
  } & React.SelectHTMLAttributes<HTMLSelectElement>) => (
    <select {...props}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock('@/components/ui/number-input', () => ({
  QuantityInput: ({
    value,
    onValueChange,
    ...props
  }: {
    value: string;
    onValueChange: (value: string) => void;
    name: string;
  } & React.InputHTMLAttributes<HTMLInputElement>) => (
    <input {...props} value={value} onChange={(event) => onValueChange(event.target.value)} />
  ),
}));
vi.mock('@/components/ui/country-select', () => ({
  CountrySelect: ({ value, name }: { value: string; name: string }) => (
    <input name={name} value={value} readOnly />
  ),
}));
vi.mock('@/components/ui/date-picker', () => ({
  DatePicker: ({
    name,
    value,
    onChange,
  }: {
    name: string;
    value: string;
    onChange: (value: string) => void;
  }) => (
    <input
      name={name}
      type="date"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));
vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
  LinkButton: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('@/components/ui/alert', () => ({
  Alert: ({ children }: { children: React.ReactNode }) => <div role="alert">{children}</div>,
}));
vi.mock('@/components/ui/panel', () => ({
  Panel: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
}));
vi.mock('@/components/ui/table', () => ({
  Table: ({ children }: { children: React.ReactNode }) => <table>{children}</table>,
  Td: ({ children }: { children: React.ReactNode }) => <td>{children}</td>,
  Th: ({ children }: { children: React.ReactNode }) => <th>{children}</th>,
}));
vi.mock('@/components/supply/item-picker', () => ({
  ItemPicker: ({ name, value }: { name: string; value: string | null }) => (
    <input name={name} value={value ?? ''} readOnly />
  ),
}));
vi.mock('@/components/supply/warehouse-picker', () => ({
  LocationPicker: ({
    name,
    value,
    onChange,
  }: {
    name: string;
    value: string | null;
    onChange: (value: string | null) => void;
  }) => (
    <select
      aria-label={name}
      name={name}
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value || null)}
    >
      <option value="">Choose</option>
      <option value="loc-1">Main</option>
      <option value="loc-2">Shelf</option>
    </select>
  ),
}));
vi.mock('@/components/supply/serial-picker', () => ({
  SerialPicker: ({
    name,
    value,
    onChange,
  }: {
    name: string;
    value: string[];
    onChange: (value: string[]) => void;
  }) => (
    <input
      aria-label={name}
      value={value.join(',')}
      onChange={(event) => onChange(event.target.value ? event.target.value.split(',') : [])}
    />
  ),
}));
vi.mock('@/components/ui/dialog', () => ({
  ConfirmDialog: ({
    trigger,
    confirmLabel,
    onConfirm,
    children,
  }: {
    trigger: React.ReactNode;
    confirmLabel: string;
    onConfirm: () => Promise<unknown>;
    children: React.ReactNode;
  }) => (
    <div>
      {trigger}
      <button onClick={() => void onConfirm()}>{confirmLabel}</button>
      {children}
    </div>
  ),
  Dialog: ({
    trigger,
    footer,
    children,
  }: {
    trigger: React.ReactNode;
    footer: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <div>
      {trigger}
      {children}
      {footer}
    </div>
  ),
  DialogClose: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocked.refresh }) }));
vi.mock('./actions', () => ({
  createDeliveryOrderAction: mocked.create,
  reserveDeliveryOrderAction: mocked.reserve,
  releaseDeliveryOrderAction: mocked.release,
  cancelDeliveryOrderAction: mocked.cancel,
}));

const { DeliveryOrderForm } = await import('./_components/delivery-order-form');
const { ReserveForm } = await import('./_components/reserve-form');
const { DeliveryActions } = await import('./_components/delivery-actions');

const ID = '11111111-1111-4111-8111-111111111111';
const line = (over: Record<string, unknown> = {}) => ({
  id: ID,
  lineNo: 1,
  salesOrderLineId: ID,
  description: 'Laptop',
  itemId: ID,
  itemCode: 'LAP',
  itemName: 'Laptop',
  tracking: 'batch',
  unitCode: 'pcs',
  quantity: '2.0000',
  orderedQuantity: '5.0000',
  plannedQuantity: '0.0000',
  dispatchedQuantity: '0.0000',
  remainingQuantity: '5.0000',
  serials: [],
  ...over,
});
const plan = {
  salesOrderId: ID,
  salesOrderNumber: 'SO-1',
  customerName: 'Acme',
  shipTo: { line: 'Street', city: 'Kathmandu', country: 'NP' },
  lines: [line()],
};
const view = {
  id: ID,
  version: 1,
  warehouseId: ID,
  status: 'draft',
  number: null,
  can: { release: false, cancel: false },
  lines: [line()],
};
let root: Root;
let host: HTMLDivElement;
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true });

async function render(node: React.ReactNode) {
  await act(() => Promise.resolve(root.render(node)));
}
async function change(
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string,
) {
  await act(() => {
    const prototype =
      element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return Promise.resolve();
  });
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocked.create.mockReset();
  mocked.reserve.mockReset();
  mocked.release.mockReset();
  mocked.cancel.mockReset();
  mocked.refresh.mockReset();
});
afterEach(async () => {
  await act(() => Promise.resolve(root.unmount()));
  host.remove();
});

describe('delivery form interactions', () => {
  it('keeps entered create quantity after another controlled field changes', async () => {
    await render(
      <DeliveryOrderForm
        plan={plan as never}
        lines={plan.lines as never}
        warehouses={[{ id: 'wh-1', code: 'W1', name: 'Main', isDefault: true }]}
        idempotencyKey="create-key"
      />,
    );
    const quantity = host.querySelector<HTMLInputElement>(`[name="qty.${ID}"]`)!;
    await change(quantity, '3.5');
    const warehouse = host.querySelector<HTMLSelectElement>('[name="warehouseId"]')!;
    await change(warehouse, '');
    expect(host.querySelector<HTMLInputElement>(`[name="qty.${ID}"]`)?.value).toBe('3.5');
  });

  it('clears batch and serial picks when a line location changes', async () => {
    const batches = {
      [ID]: [
        { id: 'batch-1', batchNo: 'B-1' },
        { id: 'batch-2', batchNo: 'B-2' },
      ],
    };
    await render(
      <ReserveForm
        view={{ ...view, lines: [line({ tracking: 'batch' })] } as never}
        batches={batches}
        idempotencyKey="reserve-key"
      />,
    );
    const location = host.querySelector<HTMLSelectElement>(`[name="location.${ID}"]`)!;
    await change(location, 'loc-1');
    const batch = host.querySelector<HTMLSelectElement>(`[name="batch.${ID}"]`)!;
    await change(batch, 'batch-2');
    await change(location, 'loc-2');
    expect(host.querySelector<HTMLSelectElement>(`[name="batch.${ID}"]`)?.value).toBe('');

    await render(
      <ReserveForm
        view={{ ...view, lines: [line({ tracking: 'serial' })] } as never}
        batches={{}}
        idempotencyKey="reserve-key"
      />,
    );
    const serialLocation = host.querySelector<HTMLSelectElement>(`[name="location.${ID}"]`)!;
    await change(serialLocation, 'loc-1');
    const serialInput = host.querySelector<HTMLInputElement>(`[aria-label="serials.${ID}"]`)!;
    await change(serialInput, 'SN-2,SN-1');
    await change(serialLocation, 'loc-2');
    expect(host.querySelector<HTMLInputElement>(`[aria-label="serials.${ID}"]`)?.value).toBe('');
  });
});

describe('delivery action retries', () => {
  it('reuses the release key after an unknown outcome, then rotates on success', async () => {
    mocked.release.mockImplementationOnce((_id, _version, key) =>
      Promise.resolve({ key, error: 'The server did not respond. Try again.' }),
    );
    mocked.release.mockResolvedValueOnce({ key: 'release-next', done: 'Released.' });
    await render(
      <DeliveryActions
        today="2026-12-14"
        dispatchKey="dispatch-key"
        ackKey="ack-key"
        view={
          {
            ...view,
            status: 'reserved',
            version: 2,
            can: { release: true, cancel: false },
          } as never
        }
      />,
    );
    const confirm = host.querySelector<HTMLButtonElement>('button:nth-of-type(2)')!;
    await act(async () => {
      confirm.click();
      await Promise.resolve();
    });
    await act(async () => {
      confirm.click();
      await Promise.resolve();
    });
    const keys = mocked.release.mock.calls.map((call) => call[2]);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(mocked.refresh).toHaveBeenCalledOnce();
  });

  it('reuses the cancel key after an unknown outcome and preserves the reason', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'cancel-original' });
    mocked.cancel.mockResolvedValueOnce({
      key: 'cancel-original',
      error: 'The server did not respond. Try again.',
    });
    mocked.cancel.mockResolvedValueOnce({ key: 'cancel-next', done: 'Cancelled.' });
    await render(
      <DeliveryActions
        today="2026-12-14"
        dispatchKey="dispatch-key"
        ackKey="ack-key"
        view={{ ...view, can: { release: false, cancel: true } } as never}
      />,
    );
    await change(host.querySelector<HTMLTextAreaElement>('[name="reason"]')!, 'Duplicate order');
    const submit = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent === 'Cancel delivery order',
    )!;
    await act(async () => {
      submit.click();
      await Promise.resolve();
    });
    await act(async () => {
      submit.click();
      await Promise.resolve();
    });
    expect(mocked.cancel.mock.calls.map((call) => [call[2], call[3]])).toEqual([
      ['Duplicate order', 'cancel-original'],
      ['Duplicate order', 'cancel-original'],
    ]);
    expect(mocked.refresh).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});
