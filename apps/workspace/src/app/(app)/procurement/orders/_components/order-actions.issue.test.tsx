// @vitest-environment jsdom
// The issue guard end to end in the browser half: the dialog submits the row version the page showed, the real
// action passes it on, and the real API helper puts it in the POST body.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { PICK_SEARCH_DELAY_MS } from '@/app/(app)/procurement/pick-existing';
import { pickBox, pickByTyping } from '@/app/(app)/procurement/pick-existing.test-helpers';
import { click, fill, mountForm, typeKeys } from '@/test/form-interactions';

import { AmendDialog, IssueDialog } from './order-actions';

const api = vi.hoisted(() => ({
  issuePurchaseOrder: vi.fn(),
  getPurchaseOrder: vi.fn(),
  amendPurchaseOrder: vi.fn(),
}));
const apiFetch = vi.hoisted(() => vi.fn());

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: ['procurement'] }),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(new Map([['procurement.po.issue', 'all']])),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
vi.mock('@/lib/api-purchase-orders', () => api);
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  apiFetch,
}));

// The picker itself searches over the network; these tests give it fixed items and drive its outcomes, the
// choose, another choose and the clear, so the item field the form posts is exercised through the real dialog
// and action. `picker.real` renders the real field in a test that watches its own box and pending request.
const LAP_OPTION = vi.hoisted(() => ({
  id: '99999999-9999-4999-8999-999999999999',
  code: 'LAP-01',
  name: 'Laptop',
  itemType: 'stock' as const,
  tracking: 'serial' as const,
  unitCode: 'pcs',
}));
const CHAIR_OPTION = vi.hoisted(() => ({
  id: '88888888-8888-4888-8888-888888888887',
  code: 'CHR-02',
  name: 'Chair',
  itemType: 'stock' as const,
  tracking: 'none' as const,
  unitCode: 'pcs',
}));
const picker = vi.hoisted(() => ({ real: false }));
vi.mock('@/components/supply/item-picker', async (original) => {
  const real = await original<typeof import('@/components/supply/item-picker')>();
  function Stub({ name, value, onChange }: Parameters<typeof real.ItemPicker>[0]) {
    return (
      <>
        <input type="hidden" name={name} value={value ?? ''} />
        <button type="button" onClick={() => onChange(LAP_OPTION.id, LAP_OPTION)}>
          Pick {name}
        </button>
        <button type="button" onClick={() => onChange(CHAIR_OPTION.id, CHAIR_OPTION)}>
          Pick chair {name}
        </button>
        <button type="button" onClick={() => onChange(null, null)}>
          Clear {name}
        </button>
      </>
    );
  }
  const ItemPicker = (props: Parameters<typeof real.ItemPicker>[0]) =>
    picker.real ? <real.ItemPicker {...props} /> : <Stub {...props} />;
  return { ...real, ItemPicker };
});

const PO = '11111111-1111-4111-8111-111111111111';
const KEY = '33333333-3333-4333-8333-333333333333';
type Call = [unknown, string, RequestInit];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  picker.real = false;
  document.body.innerHTML = '';
});

it('submits the version the page showed with the issue', async () => {
  api.issuePurchaseOrder.mockResolvedValue({ number: 'PO-1' });
  const mounted = await mountForm(
    <IssueDialog
      purchaseOrderId={PO}
      number="PO-2082-0001"
      version={3}
      termsText={null}
      idempotencyKey={KEY}
      reloadHref={`/procurement/orders/${PO}`}
    />,
  );
  try {
    await click(mounted.container.querySelector('button'));
    const seen = document.querySelector<HTMLInputElement>('input[name="expectedVersion"]');
    expect(seen?.value).toBe('3');
    await click(document.querySelector<HTMLButtonElement>('footer button[type="submit"]'));
    // Old code sent no version: the API issued whatever the order had become.
    // The terms box is on the form; left empty, it issues with no terms.
    expect(api.issuePurchaseOrder).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      PO,
      KEY,
      3,
      '',
    );
  } finally {
    await mounted.unmount();
  }
});

it('shows the terms box prefilled in the issue dialog', async () => {
  const mounted = await mountForm(
    <IssueDialog
      purchaseOrderId={PO}
      number="PO-2082-0001"
      version={3}
      termsText="Standard terms"
      idempotencyKey={KEY}
      reloadHref={`/procurement/orders/${PO}`}
    />,
  );
  try {
    await click(mounted.container.querySelector('button'));
    const box = Array.from(document.querySelectorAll<HTMLTextAreaElement>('textarea')).find((t) =>
      document.querySelector(`label[for="${t.id}"]`)?.textContent?.includes('Terms and conditions'),
    );
    expect(box?.name).toBe('termsText');
    expect(box?.value).toBe('Standard terms');
  } finally {
    await mounted.unmount();
  }
});

it('puts expectedVersion in the issue body, and sends no body without one', async () => {
  const real = await vi.importActual<typeof import('@/lib/api-purchase-orders')>(
    '@/lib/api-purchase-orders',
  );
  apiFetch.mockImplementation(() => Promise.resolve(Response.json({})));
  const session = { accessToken: 't' } as Parameters<typeof real.issuePurchaseOrder>[0];
  // The empty answer fails the schema; only the request matters here.
  await real.issuePurchaseOrder(session, PO, KEY, 3).catch(() => undefined);
  await real.issuePurchaseOrder(session, PO, KEY).catch(() => undefined);
  const [withVersion, without] = apiFetch.mock.calls as [Call, Call];
  expect(withVersion[1]).toBe(`/v1/procurement/purchase-orders/${PO}/issue`);
  expect(withVersion[2].method).toBe('POST');
  expect(JSON.parse(withVersion[2].body as string)).toEqual({ expectedVersion: 3 });
  expect(withVersion[2].headers).toMatchObject({ 'idempotency-key': KEY });
  expect(without[2].body).toBeUndefined();
});

it('amends through formatted quantity, money and whole-day terms boxes that post plain values', async () => {
  const LINE = '44444444-4444-4444-8444-444444444444';
  api.getPurchaseOrder.mockResolvedValue({
    paymentTermsDays: 30,
    lines: [{ id: LINE, orderedQuantity: '10.0000', unitPrice: '1000.00' }],
  });
  api.amendPurchaseOrder.mockResolvedValue({
    outcome: 'pending_approval',
    purchaseOrder: { currentVersion: 1 },
  });
  const mounted = await mountForm(
    <AmendDialog
      purchaseOrderId={PO}
      number="PO-2082-0001"
      idempotencyKey={KEY}
      reloadHref={`/procurement/orders/${PO}`}
      currency="NPR"
      paymentTermsDays={30}
      termsText={null}
      lines={[
        {
          id: LINE,
          lineNo: 1,
          description: 'Chair',
          uom: 'pcs',
          orderedQuantity: '10.0000',
          unitPrice: '1000.00',
          received: '0.0000',
          pending: '0.0000',
          cancelledQuantity: '0.0000',
          kind: 'goods',
          itemId: null,
          itemCode: null,
        },
      ]}
    />,
  );
  try {
    await click(mounted.container.querySelector('button'));
    const boxOf = (name: string) =>
      document
        .querySelector(`input[type="hidden"][name="${name}"]`)!
        .parentElement!.querySelector<HTMLInputElement>('input[type="text"]')!;
    const qty = boxOf(`qty:${LINE}`);
    expect(qty.getAttribute('role')).toBe('spinbutton');
    expect(
      qty.parentElement!.querySelector('button[aria-label="Increase quantity"]'),
    ).not.toBeNull();
    expect(
      qty.parentElement!.querySelector('button[aria-label="Decrease quantity"]'),
    ).not.toBeNull();
    await typeKeys(qty, '{Backspace}{Backspace}1250000');
    expect(qty.value).toBe('12,50,000');

    const price = boxOf(`price:${LINE}`);
    expect(price.parentElement!.textContent).toContain('NPR');

    const terms = boxOf('paymentTerms');
    expect(terms.getAttribute('inputmode')).toBe('numeric');
    await typeKeys(terms, '{Backspace}{Backspace}400');
    // 400 is past the 365-day limit, so the last keystroke is refused.
    expect(terms.value).toBe('40');
    await typeKeys(terms, '{Backspace}5');
    expect(terms.value).toBe('45');

    const reason = document.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        reason,
        'Vendor revised the order',
      );
      reason.dispatchEvent(new Event('input', { bubbles: true }));
      return Promise.resolve();
    });
    await click(document.querySelector<HTMLButtonElement>('footer button[type="submit"]'));
    expect(api.amendPurchaseOrder).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      PO,
      {
        reason: 'Vendor revised the order',
        paymentTermsDays: 45,
        lines: [{ poLineId: LINE, quantity: '1250000' }],
      },
      KEY,
    );
  } finally {
    await mounted.unmount();
  }
});

it('starts the amend price from a stored 100000.000 without the extra zeros and leaves it unsent', async () => {
  const LINE = '55555555-5555-4555-8555-555555555555';
  api.getPurchaseOrder.mockResolvedValue({
    paymentTermsDays: 30,
    lines: [{ id: LINE, orderedQuantity: '4.0000', unitPrice: '100000.000' }],
  });
  api.amendPurchaseOrder.mockResolvedValue({
    outcome: 'pending_approval',
    purchaseOrder: { currentVersion: 1 },
  });
  const mounted = await mountForm(
    <AmendDialog
      purchaseOrderId={PO}
      number="PO-2082-0002"
      idempotencyKey={KEY}
      reloadHref={`/procurement/orders/${PO}`}
      currency="NPR"
      paymentTermsDays={30}
      termsText={null}
      lines={[
        {
          id: LINE,
          lineNo: 1,
          description: 'Server',
          uom: 'pcs',
          orderedQuantity: '4.0000',
          unitPrice: '100000.000',
          received: '0.0000',
          pending: '0.0000',
          cancelledQuantity: '0.0000',
          kind: 'goods',
          itemId: null,
          itemCode: null,
        },
      ]}
    />,
  );
  try {
    await click(mounted.container.querySelector('button'));
    const posted = document.querySelector<HTMLInputElement>(
      `input[type="hidden"][name="price:${LINE}"]`,
    )!;
    const price = posted.parentElement!.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(price.value).toBe('1,00,000.00');
    expect(posted.value).toBe('100000');
    // The currency is shown by the box, so the label does not repeat it.
    expect(document.querySelector(`label[for="${price.id}"]`)?.textContent).toBe('Unit price');

    const terms = document
      .querySelector('input[type="hidden"][name="paymentTerms"]')!
      .parentElement!.querySelector<HTMLInputElement>('input[type="text"]')!;
    await typeKeys(terms, '{Backspace}{Backspace}45');
    const reason = document.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        reason,
        'Longer terms',
      );
      reason.dispatchEvent(new Event('input', { bubbles: true }));
      return Promise.resolve();
    });
    await click(document.querySelector<HTMLButtonElement>('footer button[type="submit"]'));
    expect(api.amendPurchaseOrder).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      PO,
      { reason: 'Longer terms', paymentTermsDays: 45, lines: [] },
      KEY,
    );
  } finally {
    await mounted.unmount();
  }
});

it('offers an item picker only when nothing has been received or is waiting, and explains unknown progress', async () => {
  const OPEN = '66666666-6666-4666-8666-666666666666';
  const RECEIVED = '77777777-7777-4777-8777-777777777777';
  const WAITING = '99999999-9999-4999-8999-999999999998';
  const UNKNOWN = '99999999-9999-4999-8999-999999999997';
  const line = {
    lineNo: 1,
    description: 'Chair',
    uom: 'pcs',
    orderedQuantity: '1.0000',
    unitPrice: '10.00',
    pending: '0.0000',
    cancelledQuantity: '0.0000',
    kind: 'goods' as const,
    itemId: null,
    itemCode: null,
  };
  const mounted = await mountForm(
    <AmendDialog
      purchaseOrderId={PO}
      number="PO-2082-0003"
      idempotencyKey={KEY}
      reloadHref={`/procurement/orders/${PO}`}
      currency="NPR"
      paymentTermsDays={30}
      termsText={null}
      lines={[
        { ...line, id: OPEN, received: '0.0000' },
        {
          ...line,
          id: RECEIVED,
          received: '1.0000',
          itemId: '88888888-8888-4888-8888-888888888888',
          itemCode: 'CAB-01',
        },
        {
          ...line,
          id: WAITING,
          received: '0.0000',
          pending: '1.0000',
          itemId: '99999999-9999-4999-8999-999999999996',
          itemCode: 'SER-01',
        },
        { ...line, id: UNKNOWN, received: null, pending: null, itemCode: 'UNK-01' },
      ]}
    />,
  );
  try {
    await click(mounted.container.querySelector('button'));
    // The open line offers the picker, and posts no item while its selection is untouched.
    expect(document.querySelector(`input[type="hidden"][name="itemPick:${OPEN}"]`)).not.toBeNull();
    expect(document.querySelector(`input[name="item:${OPEN}"]`)).toBeNull();
    // Confirmed receipts and receipts waiting in a draft both close the item for good.
    for (const id of [RECEIVED, WAITING]) {
      expect(document.querySelector(`input[name="itemPick:${id}"]`)).toBeNull();
      expect(document.querySelector(`input[name="item:${id}"]`)).toBeNull();
    }
    expect(document.body.textContent).toContain('Item CAB-01. It cannot change after a receipt.');
    expect(document.body.textContent).toContain('Item SER-01. It cannot change after a receipt.');
    // Unread progress is not zero: it closes the picker and says why, instead of guessing.
    expect(document.querySelector(`input[name="itemPick:${UNKNOWN}"]`)).toBeNull();
    expect(document.querySelector(`input[name="item:${UNKNOWN}"]`)).toBeNull();
    expect(document.body.textContent).toContain(
      'Item UNK-01 stays as it is: receipt progress could not be read.',
    );
  } finally {
    await mounted.unmount();
  }
});

/** Types into the amend dialog's reason box, which is a textarea (the `fill` helper takes inputs). */
async function typeReason(value: string) {
  const reason = document.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      reason,
      value,
    );
    reason.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
}

/** The picker stub's button for one outcome, pressed the way a person presses it. */
const pickerButton = (label: string): HTMLButtonElement =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;

/** A goods line of the amend dialog with nothing received or waiting, so its item may still change. */
const amendLine = (
  id: string,
  extra: { itemId?: string | null; itemCode?: string | null } = {},
) => ({
  id,
  lineNo: 1,
  description: 'Chair',
  uom: 'pcs',
  orderedQuantity: '1.0000',
  unitPrice: '100.00',
  received: '0.0000',
  pending: '0.0000',
  cancelledQuantity: '0.0000',
  kind: 'goods' as const,
  itemId: extra.itemId ?? null,
  itemCode: extra.itemCode ?? null,
});

const amendDialog = (id: string, line: ReturnType<typeof amendLine>) => (
  <AmendDialog
    purchaseOrderId={PO}
    number="PO-2082-0004"
    idempotencyKey={KEY}
    reloadHref={`/procurement/orders/${PO}`}
    currency="NPR"
    paymentTermsDays={30}
    termsText={null}
    lines={[line]}
  />
);

it('posts no item for a line left untouched, so a link another buyer added survives a price-only edit', async () => {
  const LINE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  // The dialog was opened before the other buyer linked LAP-01, so it still shows the line unlinked.
  api.getPurchaseOrder.mockResolvedValue({
    paymentTermsDays: 30,
    lines: [
      {
        id: LINE,
        orderedQuantity: '1.0000',
        unitPrice: '100.00',
        itemId: LAP_OPTION.id,
        itemCode: 'LAP-01',
      },
    ],
  });
  api.amendPurchaseOrder.mockResolvedValue({
    outcome: 'applied',
    purchaseOrder: { currentVersion: 2 },
  });
  const mounted = await mountForm(amendDialog(LINE, amendLine(LINE)));
  try {
    await click(mounted.container.querySelector('button'));
    // The old dialog posted an empty item field here, which cleared the other buyer's link on save.
    expect(document.querySelector(`input[name="item:${LINE}"]`)).toBeNull();
    const price = document
      .querySelector(`input[type="hidden"][name="price:${LINE}"]`)!
      .parentElement!.querySelector<HTMLInputElement>('input[type="text"]')!;
    await typeKeys(price, '{Backspace}{Backspace}90');
    // The price really moved, so the amendment is a change the API takes even with no item in it.
    expect(
      document.querySelector<HTMLInputElement>(`input[type="hidden"][name="price:${LINE}"]`)?.value,
    ).not.toBe('100');
    await typeReason('Vendor reduced the price');
    await click(document.querySelector<HTMLButtonElement>('footer button[type="submit"]'));
    const [, , body] = api.amendPurchaseOrder.mock.calls[0] as [
      unknown,
      string,
      { lines: Record<string, unknown>[] },
    ];
    // A price-only change: no item field is posted, so version 2's LAP-01 stays.
    expect(Object.keys(body.lines[0]!)).toEqual(['poLineId', 'unitPrice']);
    expect(body.lines[0]!['poLineId']).toBe(LINE);
  } finally {
    await mounted.unmount();
  }
});

it('posts an explicit removal for a linked item the person removes', async () => {
  const LINE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  api.getPurchaseOrder.mockResolvedValue({
    paymentTermsDays: 30,
    lines: [
      {
        id: LINE,
        orderedQuantity: '1.0000',
        unitPrice: '100.00',
        itemId: LAP_OPTION.id,
        itemCode: 'LAP-01',
      },
    ],
  });
  api.amendPurchaseOrder.mockResolvedValue({
    outcome: 'applied',
    purchaseOrder: { currentVersion: 2 },
  });
  const mounted = await mountForm(
    amendDialog(LINE, amendLine(LINE, { itemId: LAP_OPTION.id, itemCode: 'LAP-01' })),
  );
  try {
    await click(mounted.container.querySelector('button'));
    // The linked line shows its item with Remove as its own explicit control.
    expect(document.body.textContent).toContain('Linked item: LAP-01');
    await click(pickerButton('Remove item'));
    // Removing keeps the field and empties it: the action reads that as itemId: null.
    expect(
      document.querySelector<HTMLInputElement>(`input[type="hidden"][name="item:${LINE}"]`)?.value,
    ).toBe('');
    await typeReason('Clear the item');
    await click(document.querySelector<HTMLButtonElement>('footer button[type="submit"]'));
    expect(api.amendPurchaseOrder.mock.calls[0]?.[2]).toEqual({
      reason: 'Clear the item',
      lines: [{ poLineId: LINE, itemId: null }],
    });
  } finally {
    await mounted.unmount();
  }
});

it('posts no item when the selection is changed and cancelled', async () => {
  const LINE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  api.getPurchaseOrder.mockResolvedValue({
    paymentTermsDays: 30,
    lines: [{ id: LINE, orderedQuantity: '1.0000', unitPrice: '100.00', itemId: null }],
  });
  api.amendPurchaseOrder.mockResolvedValue({
    outcome: 'applied',
    purchaseOrder: { currentVersion: 2 },
  });
  const mounted = await mountForm(amendDialog(LINE, amendLine(LINE)));
  try {
    await click(mounted.container.querySelector('button'));
    await click(pickerButton(`Pick itemPick:${LINE}`));
    expect(document.querySelector(`input[name="item:${LINE}"]`)).not.toBeNull();
    await click(pickerButton('Cancel item change'));
    // Back where it started: the line posts no item at all.
    expect(document.querySelector(`input[name="item:${LINE}"]`)).toBeNull();
    const price = document
      .querySelector(`input[type="hidden"][name="price:${LINE}"]`)!
      .parentElement!.querySelector<HTMLInputElement>('input[type="text"]')!;
    await typeKeys(price, '{Backspace}{Backspace}90');
    await typeReason('Vendor reduced the price');
    await click(document.querySelector<HTMLButtonElement>('footer button[type="submit"]'));
    const [, , body] = api.amendPurchaseOrder.mock.calls[0] as [
      unknown,
      string,
      { lines: Record<string, unknown>[] },
    ];
    expect(Object.keys(body.lines[0]!)).toEqual(['poLineId', 'unitPrice']);
  } finally {
    await mounted.unmount();
  }
});

it('keeps the stored item when the picker answers without one while searching', async () => {
  const LINE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  api.getPurchaseOrder.mockResolvedValue({
    paymentTermsDays: 30,
    lines: [
      {
        id: LINE,
        orderedQuantity: '1.0000',
        unitPrice: '100.00',
        itemId: LAP_OPTION.id,
        itemCode: 'LAP-01',
      },
    ],
  });
  api.amendPurchaseOrder.mockResolvedValue({
    outcome: 'applied',
    purchaseOrder: { currentVersion: 2 },
  });
  const mounted = await mountForm(
    amendDialog(LINE, amendLine(LINE, { itemId: LAP_OPTION.id, itemCode: 'LAP-01' })),
  );
  try {
    await click(mounted.container.querySelector('button'));
    await click(pickerButton('Change item'));
    // What typing, a null search answer or an abandoned search produces. It must not unlink the item.
    await click(pickerButton(`Clear itemPick:${LINE}`));
    expect(document.querySelector(`input[name="item:${LINE}"]`)).toBeNull();
    expect(document.body.textContent).toContain('Linked item: LAP-01');
    const price = document
      .querySelector(`input[type="hidden"][name="price:${LINE}"]`)!
      .parentElement!.querySelector<HTMLInputElement>('input[type="text"]')!;
    await typeKeys(price, '{Backspace}{Backspace}90');
    await typeReason('Vendor reduced the price');
    await click(document.querySelector<HTMLButtonElement>('footer button[type="submit"]'));
    const [, , body] = api.amendPurchaseOrder.mock.calls[0] as [
      unknown,
      string,
      { lines: Record<string, unknown>[] },
    ];
    expect(Object.keys(body.lines[0]!)).toEqual(['poLineId', 'unitPrice']);
  } finally {
    await mounted.unmount();
  }
});

it('puts the stored item back when a change of item is cancelled', async () => {
  const LINE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  api.getPurchaseOrder.mockResolvedValue({
    paymentTermsDays: 30,
    lines: [
      {
        id: LINE,
        orderedQuantity: '1.0000',
        unitPrice: '100.00',
        itemId: LAP_OPTION.id,
        itemCode: 'LAP-01',
      },
    ],
  });
  api.amendPurchaseOrder.mockResolvedValue({
    outcome: 'applied',
    purchaseOrder: { currentVersion: 2 },
  });
  const mounted = await mountForm(
    amendDialog(LINE, amendLine(LINE, { itemId: LAP_OPTION.id, itemCode: 'LAP-01' })),
  );
  try {
    await click(mounted.container.querySelector('button'));
    await click(pickerButton('Change item'));
    await click(pickerButton(`Pick chair itemPick:${LINE}`));
    // A real change: the form would post the new item.
    expect(
      document.querySelector<HTMLInputElement>(`input[type="hidden"][name="item:${LINE}"]`)?.value,
    ).toBe(CHAIR_OPTION.id);
    await click(pickerButton(`Pick itemPick:${LINE}`));
    // Picking the original again is a changed-back choice: no item is posted.
    expect(document.querySelector(`input[name="item:${LINE}"]`)).toBeNull();
    await click(pickerButton(`Pick chair itemPick:${LINE}`));
    await click(pickerButton('Cancel item change'));
    // Cancelling the change keeps LAP-01 and posts no item at all.
    expect(document.querySelector(`input[name="item:${LINE}"]`)).toBeNull();
    expect(document.body.textContent).toContain('Linked item: LAP-01');
    const price = document
      .querySelector(`input[type="hidden"][name="price:${LINE}"]`)!
      .parentElement!.querySelector<HTMLInputElement>('input[type="text"]')!;
    await typeKeys(price, '{Backspace}{Backspace}90');
    await typeReason('Vendor reduced the price');
    await click(document.querySelector<HTMLButtonElement>('footer button[type="submit"]'));
    const [, , body] = api.amendPurchaseOrder.mock.calls[0] as [
      unknown,
      string,
      { lines: Record<string, unknown>[] },
    ];
    expect(Object.keys(body.lines[0]!)).toEqual(['poLineId', 'unitPrice']);
  } finally {
    await mounted.unmount();
  }
});

/** Lets the picker's typing pause run out, so its search has really been asked for. */
const waitPastSearchDelay = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, PICK_SEARCH_DELAY_MS + 50)));

it('posts only the item when the price moved under the open dialog', async () => {
  const LINE = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
  // The dialog opened at 100. An increase to 110 was approved before this person submitted.
  api.getPurchaseOrder.mockResolvedValue({
    paymentTermsDays: 30,
    lines: [{ id: LINE, orderedQuantity: '1.0000', unitPrice: '110.00', itemId: null }],
  });
  api.amendPurchaseOrder.mockResolvedValue({
    outcome: 'applied',
    purchaseOrder: { currentVersion: 2 },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(() => Promise.resolve(root.render(amendDialog(LINE, amendLine(LINE)))));
    await click(container.querySelector('button'));
    expect(document.querySelector<HTMLInputElement>(`input[name="openPrice:${LINE}"]`)?.value).toBe(
      '100.00',
    );
    // A parent refresh changes the live line to 110 while the controlled editor remains at 100.
    await act(() =>
      Promise.resolve(
        root.render(amendDialog(LINE, { ...amendLine(LINE), unitPrice: '110.00' })),
      ),
    );
    expect(document.querySelector<HTMLInputElement>(`input[name="openPrice:${LINE}"]`)?.value).toBe(
      '100.00',
    );
    await click(pickerButton(`Pick itemPick:${LINE}`));
    await typeReason('Link the item');
    await click(document.querySelector<HTMLButtonElement>('footer button[type="submit"]'));
    // The stale 100 this dialog showed is not a change made here: it is left out, so 110 stays.
    expect(api.amendPurchaseOrder.mock.calls[0]?.[2]).toEqual({
      reason: 'Link the item',
      lines: [{ poLineId: LINE, itemId: LAP_OPTION.id }],
    });
  } finally {
    await act(() => Promise.resolve(root.unmount()));
    container.remove();
  }
});

it('cancels a pick on an empty line to a blank box and aborts its search', async () => {
  picker.real = true;
  const LINE = 'ffffffff-ffff-4fff-8fff-fffffffffff2';
  let aborted = false;
  const fetchMock = vi.fn<typeof fetch>();
  fetchMock
    .mockImplementationOnce(() => Promise.resolve(Response.json({ items: [LAP_OPTION] })))
    .mockImplementationOnce((_input, init) => {
      const signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });
  vi.stubGlobal('fetch', fetchMock);
  api.getPurchaseOrder.mockResolvedValue({
    paymentTermsDays: 30,
    lines: [{ id: LINE, orderedQuantity: '1.0000', unitPrice: '100.00', itemId: null }],
  });
  api.amendPurchaseOrder.mockResolvedValue({
    outcome: 'applied',
    purchaseOrder: { currentVersion: 2 },
  });
  const mounted = await mountForm(amendDialog(LINE, amendLine(LINE)));
  try {
    await click(mounted.container.querySelector('button'));
    const form = document.querySelector('form')!;
    // An empty line shows its picker at once, blank.
    expect(pickBox(document.body, `itemPick:${LINE}`).value).toBe('');
    await fill(pickBox(document.body, `itemPick:${LINE}`), 'lap');
    await waitPastSearchDelay();
    await pickByTyping(document.body, `itemPick:${LINE}`, 'lap', 'LAP-01 Laptop');
    expect(pickBox(document.body, `itemPick:${LINE}`).value).toBe('LAP-01 Laptop');
    expect(new FormData(form).get(`item:${LINE}`)).toBe(LAP_OPTION.id);

    // A second search is still in flight when the change is cancelled.
    await fill(pickBox(document.body, `itemPick:${LINE}`), 'cha');
    await waitPastSearchDelay();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(aborted).toBe(false);
    await click(pickerButton('Cancel item change'));

    // Back to blank: no item is sent, and the search it left behind is cancelled.
    expect(pickBox(document.body, `itemPick:${LINE}`).value).toBe('');
    expect(new FormData(form).has(`item:${LINE}`)).toBe(false);
    expect(aborted).toBe(true);

    const price = document
      .querySelector(`input[type="hidden"][name="price:${LINE}"]`)!
      .parentElement!.querySelector<HTMLInputElement>('input[type="text"]')!;
    await typeKeys(price, '{Backspace}{Backspace}90');
    await typeReason('Vendor reduced the price');
    await click(document.querySelector<HTMLButtonElement>('footer button[type="submit"]'));
    const [, , body] = api.amendPurchaseOrder.mock.calls[0] as [
      unknown,
      string,
      { lines: Record<string, unknown>[] },
    ];
    expect(Object.keys(body.lines[0]!)).toEqual(['poLineId', 'unitPrice']);
  } finally {
    await mounted.unmount();
  }
});
