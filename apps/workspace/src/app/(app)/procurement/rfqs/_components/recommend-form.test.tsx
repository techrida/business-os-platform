// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

import { RecommendForm } from './decision-forms';

const RFQ = '11111111-1111-4111-8111-111111111111';
const QUOTE = '22222222-2222-4222-8222-222222222222';
const NOTE = 'One quote is enough: the total is at or below NPR 5,000.00.';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const render = (extra: { emergency: boolean; exemptionNote: string | null }) =>
  mountForm(
    <RecommendForm
      action={vi.fn()}
      idempotencyKey="k"
      rfqId={RFQ}
      choices={[{ id: QUOTE, label: 'Himal Traders, NPR 1,130.00' }]}
      reloadHref="/procurement/rfqs/x"
      {...extra}
    />,
  );

it('shows the emergency field and the exemption note only when they apply', async () => {
  const on = await render({ emergency: true, exemptionNote: NOTE });
  try {
    expect(on.container.querySelector('textarea[name="emergencyVendorRationale"]')).not.toBeNull();
    expect(on.container.textContent).toContain('Why this vendor (emergency purchase)');
    expect(on.container.textContent).toContain(NOTE);
    expect(
      on.container.querySelector<HTMLInputElement>('input[type="hidden"][name="emergency"]')?.value,
    ).toBe('1');
  } finally {
    await on.unmount();
  }
  const off = await render({ emergency: false, exemptionNote: null });
  try {
    expect(off.container.querySelector('textarea[name="emergencyVendorRationale"]')).toBeNull();
    expect(off.container.textContent).not.toContain('Why this vendor');
    expect(off.container.textContent).not.toContain('One quote is enough');
    expect(off.container.querySelector('input[name="emergency"]')).toBeNull();
  } finally {
    await off.unmount();
  }
});
