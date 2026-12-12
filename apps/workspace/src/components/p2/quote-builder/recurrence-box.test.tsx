// @vitest-environment jsdom
// The recurrence box of a recurring quotation (P7 C21).
import { afterEach, describe, expect, it } from 'vitest';

import { mountForm } from '@/test/form-interactions';

import type { BuilderRecurrence } from './model';
import { RecurrenceBox } from './recurrence-box';

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const VALUE: BuilderRecurrence = {
  frequency: 'monthly',
  calendar: 'bs',
  billTiming: 'advance',
  periodAmount: '50000',
  termPeriods: '12',
  firstPeriodStart: '2026-04-14',
  renewalMode: 'notify',
  renewalNoticeDays: '30',
};

describe('RecurrenceBox', () => {
  it('U1 shows the seven fields and the total before VAT', async () => {
    const mounted = await mountForm(
      <RecurrenceBox value={VALUE} disabled={false} currency="NPR" onChange={() => {}} />,
    );
    unmount = mounted.unmount;
    const text = mounted.container.textContent ?? '';
    for (const label of [
      'Every',
      'Calendar',
      'Bill',
      'Amount per period',
      'Number of periods',
      'First period starts',
      'At the end',
    ]) {
      expect(text).toContain(label);
    }
    expect(text).toContain('Total before VAT:');
    expect(text).toContain('6,00,000');
  });

  it('shows "not set yet" while the amount is empty', async () => {
    const mounted = await mountForm(
      <RecurrenceBox
        value={{ ...VALUE, periodAmount: '' }}
        disabled={false}
        currency="NPR"
        onChange={() => {}}
      />,
    );
    unmount = mounted.unmount;
    expect(mounted.container.textContent).toContain('not set yet');
  });
});
