// @vitest-environment jsdom
import type { FiscalPeriodDto, FiscalYearDto } from '@bos/contracts';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import {
  parsePeriodParam,
  PeriodPicker,
  periodParamOf,
  type PeriodPickerValue,
} from './period-picker';

let params = new URLSearchParams();
const router = { push: vi.fn(), replace: vi.fn() };

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/accounting/reports',
  useSearchParams: () => params,
}));

const TS = '2026-01-01T00:00:00Z';

const period = (
  id: string,
  fiscalYearId: string,
  periodNo: number,
  name: string,
  startDate: string,
  endDate: string,
): FiscalPeriodDto => ({
  id,
  fiscalYearId,
  periodNo,
  bsYear: 2082,
  bsMonth: periodNo + 3,
  name,
  startDate,
  endDate,
  status: 'open',
  softClosedAt: null,
  softClosedBy: null,
  hardClosedAt: null,
  hardClosedBy: null,
  reopenRequestId: null,
  lastReopenReason: null,
  version: 1,
  createdAt: TS,
  updatedAt: TS,
  notPosted: 0,
});

const FY_OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const FY_NEW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const P_OLD_1 = '11111111-1111-4111-8111-111111111111';
const P_NEW_1 = '22222222-2222-4222-8222-222222222222';
const P_NEW_2 = '33333333-3333-4333-8333-333333333333';

const YEARS: FiscalYearDto[] = [
  {
    id: FY_OLD,
    label: '2081/82',
    startDate: '2024-07-16',
    endDate: '2025-07-15',
    status: 'open',
    closedAt: null,
    closedBy: null,
    closingJournalId: null,
    createdBy: null,
    version: 1,
    createdAt: TS,
    updatedAt: TS,
    periods: [period(P_OLD_1, FY_OLD, 1, 'Shrawan 2081', '2024-07-16', '2024-08-16')],
  },
  {
    id: FY_NEW,
    label: '2082/83',
    startDate: '2025-07-17',
    endDate: '2026-07-16',
    status: 'open',
    closedAt: null,
    closedBy: null,
    closingJournalId: null,
    createdBy: null,
    version: 1,
    createdAt: TS,
    updatedAt: TS,
    periods: [
      period(P_NEW_2, FY_NEW, 2, 'Bhadra 2082', '2025-08-17', '2025-09-16'),
      period(P_NEW_1, FY_NEW, 1, 'Shrawan 2082', '2025-07-17', '2025-08-16'),
    ],
  },
];

let mounted: Awaited<ReturnType<typeof mountForm>>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  params = new URLSearchParams('tab=tb');
  router.push.mockClear();
  router.replace.mockClear();
});

afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

async function typeSegment(segment: Element, text: string) {
  await act(() => Promise.resolve((segment as HTMLElement).focus()));
  for (const data of text) {
    const event = new InputEvent('beforeinput', {
      data,
      inputType: 'insertText',
      bubbles: true,
      cancelable: true,
    });
    await act(() => Promise.resolve(segment.dispatchEvent(event)));
  }
}

async function fillDateField(groupLabel: string, iso: string) {
  const group = Array.from(mounted.container.querySelectorAll<HTMLElement>('[role="group"]')).find(
    (el) => {
      const labelledBy = el.getAttribute('aria-labelledby');
      if (!labelledBy) return false;
      return labelledBy
        .split(' ')
        .some((id) => document.getElementById(id)?.textContent?.trim() === groupLabel);
    },
  );
  if (!group) throw new Error(`Missing date group "${groupLabel}"`);
  const [y, m, d] = iso.split('-');
  await typeSegment(group.querySelector('[data-type="month"]')!, m!);
  await typeSegment(group.querySelector('[data-type="day"]')!, d!);
  await typeSegment(group.querySelector('[data-type="year"]')!, y!);
}

describe('parsePeriodParam & periodParamOf', () => {
  it('round-trips period ids and date ranges, and rejects invalid ranges', () => {
    expect(parsePeriodParam(P_NEW_1)).toEqual({ kind: 'period', periodId: P_NEW_1 });
    expect(parsePeriodParam('2025-07-17..2025-08-16')).toEqual({
      kind: 'range',
      from: '2025-07-17',
      to: '2025-08-16',
    });
    expect(parsePeriodParam('2025-08-16..2025-07-17')).toBeNull();
    expect(parsePeriodParam('2025-02-31..2025-03-10')).toBeNull();
    expect(parsePeriodParam('not-a-period')).toBeNull();
    expect(parsePeriodParam(null)).toBeNull();

    expect(periodParamOf({ kind: 'period', periodId: P_NEW_1 })).toBe(P_NEW_1);
    expect(periodParamOf({ kind: 'range', from: '2025-07-17', to: '2025-08-16' })).toBe(
      '2025-07-17..2025-08-16',
    );
  });
});

describe('PeriodPicker (W2)', () => {
  it('orders newest fiscal year first, navigates with param, and shows disabled state when empty', async () => {
    const onChange = vi.fn();
    mounted = await mountForm(
      <PeriodPicker
        fiscalYears={YEARS}
        value={{ kind: 'period', periodId: P_NEW_1 }}
        onChange={onChange}
        param="period"
      />,
    );

    const trigger = mounted.container.querySelector('button')!;
    expect(trigger.textContent).toContain('Shrawan 2082 (2025-07-17 to 2025-08-16)');
    await click(trigger);
    const optionTexts = Array.from(document.querySelectorAll('[role="option"]')).map((el) =>
      el.textContent?.trim(),
    );
    expect(optionTexts).toEqual([
      'Shrawan 2082 (2025-07-17 to 2025-08-16)',
      'Bhadra 2082 (2025-08-17 to 2025-09-16)',
      'Shrawan 2081 (2024-07-16 to 2024-08-16)',
    ]);
    expect(optionTexts).not.toContain('No comparison');

    const bhadra = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (el) => el.textContent?.includes('Bhadra 2082'),
    )!;
    await click(bhadra);

    expect(onChange).toHaveBeenCalledWith({ kind: 'period', periodId: P_NEW_2 });
    expect(router.push).toHaveBeenCalledWith(`/accounting/reports?tab=tb&period=${P_NEW_2}`, {
      scroll: false,
    });

    await mounted.unmount();
    mounted = await mountForm(
      <PeriodPicker fiscalYears={[]} value={{ kind: 'period', periodId: '' }} />,
    );
    const emptyTrigger = mounted.container.querySelector('button')!;
    expect(emptyTrigger.disabled).toBe(true);
    expect(emptyTrigger.textContent).toContain('No periods yet');
  });

  it('supports Custom range and only emits range when from <= to', async () => {
    const onChange = vi.fn();
    function Wrapper() {
      const [val, setVal] = useState<PeriodPickerValue>({ kind: 'period', periodId: P_NEW_1 });
      return (
        <PeriodPicker
          fiscalYears={YEARS}
          value={val}
          allowRange
          onChange={(next) => {
            onChange(next);
            setVal(next);
          }}
        />
      );
    }
    mounted = await mountForm(<Wrapper />);
    const trigger = mounted.container.querySelector('button')!;
    await click(trigger);
    const customOption = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (el) => el.textContent?.trim() === 'Custom range',
    )!;
    await click(customOption);

    expect(onChange).not.toHaveBeenCalled();

    await fillDateField('From', '2025-08-16');
    await fillDateField('To', '2025-07-17');
    expect(onChange).not.toHaveBeenCalled();

    await fillDateField('To', '2025-09-16');
    expect(onChange).toHaveBeenCalledWith({
      kind: 'range',
      from: '2025-08-16',
      to: '2025-09-16',
    });
  });

  it('supports an optional comparison that starts empty, selects a period, and can be cleared', async () => {
    const onChange = vi.fn();
    function OptionalPicker() {
      const [value, setValue] = useState<PeriodPickerValue | null>(null);
      return (
        <PeriodPicker
          fiscalYears={YEARS}
          value={value}
          allowEmpty
          onChange={(next) => {
            onChange(next);
            setValue(next);
          }}
          param="compare"
          label="Compare with"
        />
      );
    }

    mounted = await mountForm(<OptionalPicker />);
    const trigger = mounted.container.querySelector('button')!;
    expect(trigger.textContent).toContain('No comparison');

    await click(trigger);
    const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options[0]?.textContent?.trim()).toBe('No comparison');
    const selectedPeriod = options.find((el) => el.textContent?.includes('Shrawan 2082'))!;
    await click(selectedPeriod);

    expect(onChange).toHaveBeenLastCalledWith({ kind: 'period', periodId: P_NEW_1 });
    expect(router.push).toHaveBeenLastCalledWith(`/accounting/reports?tab=tb&compare=${P_NEW_1}`, {
      scroll: false,
    });
    expect(trigger.textContent).toContain('Shrawan 2082');

    await click(trigger);
    const noComparison = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (el) => el.textContent?.trim() === 'No comparison',
    )!;
    await click(noComparison);

    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(router.push).toHaveBeenLastCalledWith('/accounting/reports?tab=tb&compare=', {
      scroll: false,
    });
    expect(trigger.textContent).toContain('No comparison');
  });
});
