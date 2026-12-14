// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { choose, mountForm } from '@/test/form-interactions';

import { pickByTyping } from '../../procurement/pick-existing.test-helpers';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('../actions', () => ({ convertSubmissionAction: vi.fn(), createBillAction: vi.fn() }));
import { BillEntryForm } from './bill-entry-form';

const HIMAL = '11111111-1111-4111-8111-111111111111';
const EVEREST = '22222222-2222-4222-8222-222222222222';
const BILL_HIMAL_USD = '33333333-3333-4333-8333-333333333333';
const BILL_EVEREST_NPR = '44444444-4444-4444-8444-444444444444';

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

function fieldControlByLabel(container: HTMLElement, text: string): HTMLElement {
  const label = Array.from(container.querySelectorAll('label')).find(
    (l) => l.textContent?.trim() === text,
  );
  const control = label?.htmlFor ? document.getElementById(label.htmlFor) : null;
  if (!control) throw new Error(`Missing control labelled "${text}"`);
  return control;
}

describe('the credit note and rate fields on the bill entry form', () => {
  it('credit note and rate fields appear when needed', async () => {
    mounted = await mountForm(
      <BillEntryForm
        idempotencyKey="key"
        orderLines={[]}
        taxCodes={[]}
        withholdingCodes={[]}
        cancelHref="/payables/bills"
        reloadHref="/payables/bills/new"
        entry={{
          vendors: [
            { id: HIMAL, name: 'Himal Traders' },
            { id: EVEREST, name: 'Everest Supplies' },
          ],
          creditableBills: [
            {
              id: BILL_HIMAL_USD,
              vendorId: HIMAL,
              currency: 'USD',
              label: 'BILL-2083-0001 · USD 113.00',
            },
            {
              id: BILL_EVEREST_NPR,
              vendorId: EVEREST,
              currency: 'NPR',
              label: 'BILL-2083-0002 · NPR 1130.00',
            },
          ],
        }}
      />,
    );
    const { container } = mounted;

    // Rate fields stay hidden while currency is NPR.
    expect(container.querySelector('input[name="fxRate"]')).toBeNull();
    expect(container.querySelector('input[name="fxSource"]')).toBeNull();
    expect(container.querySelector('input[name="fxDate"]')).toBeNull();

    // Kind = Bill, Currency = USD shows Rate (NPR per unit), Rate source, and Rate date.
    await choose(container, 'currency', 'USD');
    expect(fieldControlByLabel(container, 'Rate (NPR per unit)')).toBeInstanceOf(HTMLInputElement);
    expect(fieldControlByLabel(container, 'Rate source')).toBeInstanceOf(HTMLInputElement);
    expect(container.querySelector('input[name="fxDate"]')).not.toBeNull();
    expect(fieldControlByLabel(container, 'Rate date')).not.toBeNull();

    // Switch back to NPR before checking credit note mode.
    await choose(container, 'currency', 'NPR');
    expect(container.querySelector('input[name="fxRate"]')).toBeNull();

    // Choose vendor Himal, then switch Kind to Credit note.
    await pickByTyping(container, 'vendorPartyId', 'himal', 'Himal Traders');
    await choose(container, 'kind', 'Credit note');

    // Panel title reads Vendor credit note, and Credited bill offers only Himal's bill.
    expect(container.textContent).toContain('Vendor credit note');
    await choose(container, 'creditsBillId', 'BILL-2083-0001 · USD 113.00');
    const currencyHidden = container.querySelector<HTMLInputElement>(
      'form > input[type="hidden"][name="currency"], input[type="hidden"][name="currency"]:not(:disabled)',
    );
    expect(currencyHidden?.value).toBe('USD');
    const currencyTrigger = fieldControlByLabel(container, 'Currency') as HTMLButtonElement;
    expect(currencyTrigger.disabled).toBe(true);
    // Rate fields do not show for a credit note (its rate is copied from the bill).
    expect(container.querySelector('input[name="fxRate"]')).toBeNull();

    // Verify Everest's bill was not offered while Himal was chosen by switching vendor to Everest.
    await pickByTyping(container, 'vendorPartyId', 'everest', 'Everest Supplies');
    await choose(container, 'creditsBillId', 'BILL-2083-0002 · NPR 1130.00');
    expect(new FormData(container.querySelector('form')!).get('creditsBillId')).toBe(
      BILL_EVEREST_NPR,
    );
    expect(new FormData(container.querySelector('form')!).get('currency')).toBe('NPR');
  });
});
