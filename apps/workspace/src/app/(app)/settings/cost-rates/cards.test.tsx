// @vitest-environment jsdom
import type { EmployeeCostRateDto } from '@bos/contracts';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm, submit, typeKeys } from '@/test/form-interactions';

import { AddRateDialog, EndRateDialog, RateCard, WorkdayCard } from './cards';

const actions = vi.hoisted(() => ({
  addRateAction: vi.fn(),
  endRateAction: vi.fn(),
  saveWorkdayAction: vi.fn(),
}));
vi.mock('./actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const person = { id: 'c54eb755-7184-4a7e-9331-865a54d024c1', name: 'Asha', role: 'Engineer' };
const rate: EmployeeCostRateDto = {
  id: 'a54eb755-7184-4a7e-9331-865a54d024c1',
  userId: person.id,
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  currency: 'NPR',
  hourlyRate: '1250000.00',
  dailyRate: null,
  billableHourlyRate: null,
  billableDailyRate: null,
  version: 1,
};
const today = '2026-12-01';
let mounted: Awaited<ReturnType<typeof mountForm>>;
const button = (name: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll('button')).find((b) => b.textContent === name) ?? null;

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  actions.addRateAction.mockResolvedValue({ status: 'ok', message: 'Rate added.' });
  actions.endRateAction.mockResolvedValue({ status: 'ok', message: 'Rate ended.' });
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

describe('cost rate settings', () => {
  it('shows the rate table and the half day, but hides all write controls for a reader', async () => {
    mounted = await mountForm(
      <>
        <WorkdayCard workday={{ workdayHours: '7.5', version: 1 }} canWrite={false} />
        <RateCard person={person} rates={[rate]} today={today} currencies={[]} canWrite={false} />
      </>,
    );
    expect(mounted.container.textContent).toContain('a half day is 3.75 h');
    expect(mounted.container.querySelector('table')?.textContent).toContain('NPR 12,50,000.00');
    expect(mounted.container.querySelector('table')?.textContent).toContain('Current');
    expect(button('Add rate')).toBeNull();
    expect(button('End rate')).toBeNull();
    expect(button('Save workday')).toBeNull();
    expect(mounted.container.querySelector('input')).toBeNull();
  });

  it('requires a positive hourly cost and formats money live before submitting', async () => {
    mounted = await mountForm(<AddRateDialog person={person} today={today} currencies={['NPR']} />);
    await click(button('Add rate'));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await submit(dialog);
    expect(dialog.textContent).toContain('Enter a rate above zero.');
    expect(actions.addRateAction).not.toHaveBeenCalled();

    const label = Array.from(dialog.querySelectorAll('label')).find(
      (el) => el.textContent === 'Hourly cost rate',
    )!;
    const box = document.getElementById(label.htmlFor) as HTMLInputElement;
    await typeKeys(box, '0');
    await submit(dialog);
    expect(actions.addRateAction).not.toHaveBeenCalled();

    box.setSelectionRange(0, box.value.length);
    await typeKeys(box, '1250000');
    expect(box.value).toBe('12,50,000');
    await submit(dialog);
    expect(actions.addRateAction).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: person.id,
        effectiveFrom: today,
        hourlyRate: '1250000',
        currency: 'NPR',
      }),
    );
  });

  it('requires a nonblank reason before ending the rate', async () => {
    mounted = await mountForm(<EndRateDialog rate={rate} today={today} />);
    await click(button('End rate'));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await click(button('End rate', dialog));
    expect(actions.endRateAction).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('Enter a reason for ending the rate.');
    const reason = dialog.querySelector('textarea')!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        reason,
        'Contract ended',
      );
      reason.dispatchEvent(new Event('input', { bubbles: true }));
      return Promise.resolve();
    });
    await click(button('End rate', dialog));
    expect(actions.endRateAction).toHaveBeenCalledWith(rate.id, {
      expectedVersion: 1,
      reason: 'Contract ended',
    });
  });
});
