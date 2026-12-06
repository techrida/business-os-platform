// @vitest-environment jsdom
// The builder's billing choice (P7 C22): a fixed schedule or time and materials. Recurring is not offered yet.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { choose, click, mountForm } from '@/test/form-interactions';

import { BillingModeSelect } from './billing-mode-select';

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

describe('BillingModeSelect', () => {
  it('U1 offers fixed schedule and time and materials, not recurring', async () => {
    const mounted = await mountForm(
      <BillingModeSelect value="schedule" disabled={false} onChange={() => {}} />,
    );
    unmount = mounted.unmount;
    const trigger = mounted.container
      .querySelector('input[type="hidden"][name="billingMode"]')
      ?.parentElement?.querySelector('button');
    await click(trigger ?? null);
    const labels = Array.from(document.querySelectorAll('[role="option"]')).map((o) =>
      o.textContent?.trim(),
    );
    expect(labels).toEqual(['Fixed schedule', 'Time and materials']);
  });

  it('U2 calls onChange with time_material', async () => {
    const onChange = vi.fn();
    const mounted = await mountForm(
      <BillingModeSelect value="schedule" disabled={false} onChange={onChange} />,
    );
    unmount = mounted.unmount;
    await choose(mounted.container, 'billingMode', 'Time and materials');
    expect(onChange).toHaveBeenCalledWith('time_material');
  });
});
