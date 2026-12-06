// @vitest-environment jsdom
import { BS_MONTH_NAMES_EN, bsMonthRange, daysInBsMonth } from '@bos/locale';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';
import { MonthGrid } from './month-grid';

let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

const { start } = bsMonthRange(2083, 8);
/** The AD date of BS day `n` of 2083 month 8. */
const dayOf = (n: number) => {
  const t = new Date(`${start}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n - 1);
  return t.toISOString().slice(0, 10);
};
const cell = (date: string) =>
  mounted.container.querySelector(`time[datetime="${date}"]`)?.closest('[data-kind]');

describe('MonthGrid', () => {
  it('draws every day of the BS month after the right number of blanks', async () => {
    mounted = await mountForm(<MonthGrid label="Holidays" bsYear={2083} bsMonth={8} days={[]} />);
    expect(mounted.container.querySelectorAll('[data-kind]')).toHaveLength(daysInBsMonth(2083, 8));
    expect(mounted.container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(
      new Date(`${start}T00:00:00Z`).getUTCDay(),
    );
    expect(mounted.container.querySelector('strong')?.textContent).toBe(
      `${BS_MONTH_NAMES_EN[7]} 2083`,
    );
  });

  it('shades holidays and weekends and shows notes and badges', async () => {
    mounted = await mountForm(
      <MonthGrid
        label="Holidays"
        bsYear={2083}
        bsMonth={8}
        days={[
          { date: dayOf(2), kind: 'holiday', note: 'Test Holiday' },
          { date: dayOf(3), kind: 'weekend' },
          { date: dayOf(4), badges: [{ key: 'b', label: 'On leave', href: '/x' }] },
        ]}
      />,
    );
    expect(cell(dayOf(2))?.getAttribute('data-kind')).toBe('holiday');
    expect(cell(dayOf(3))?.getAttribute('data-kind')).toBe('weekend');
    expect(cell(dayOf(4))?.getAttribute('data-kind')).toBe('workday');
    expect(cell(dayOf(2))?.textContent).toContain('Test Holiday');
    const link = [...mounted.container.querySelectorAll('a')].find(
      (a) => a.textContent === 'On leave',
    );
    expect(link?.getAttribute('href')).toBe('/x');
  });

  it('previous and next links appear only when given', async () => {
    mounted = await mountForm(
      <MonthGrid label="Holidays" bsYear={2083} bsMonth={8} days={[]} prevHref="?month=7" />,
    );
    const texts = [...mounted.container.querySelectorAll('a')].map((a) => a.textContent);
    expect(texts).toContain('Previous month');
    expect(texts).not.toContain('Next month');
  });

  it('two clicks pick a range in date order; Escape clears', async () => {
    const onSelectRange = vi.fn();
    mounted = await mountForm(
      <MonthGrid
        label="Holidays"
        bsYear={2083}
        bsMonth={8}
        days={[]}
        onSelectRange={onSelectRange}
      />,
    );
    const button = (n: number) => cell(dayOf(n))?.querySelector('button') ?? null;
    await click(button(10));
    expect(button(10)?.getAttribute('aria-pressed')).toBe('true');
    await click(button(3));
    expect(onSelectRange).toHaveBeenCalledTimes(1);
    expect(onSelectRange).toHaveBeenCalledWith(dayOf(3), dayOf(10));
    await click(button(5));
    await act(() =>
      Promise.resolve(
        button(5)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
      ),
    );
    expect(button(5)?.getAttribute('aria-pressed')).toBe('false');
    await click(button(7));
    expect(onSelectRange).toHaveBeenCalledTimes(1);
  });
});
