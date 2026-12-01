// SPDX-License-Identifier: AGPL-3.0-only
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DEFAULT_BLOCK_WIDTH,
  createGanttViews,
  currentViewDataWithView,
} from '../constants/gantt.js';
import type { ChartDataType, TGanttViews } from '../types/gantt.js';
import { EStartOfTheWeek } from '../types/state.js';
import {
  CalendarDateError,
  addDays,
  calendarDateFromDayNumber,
  formatDayNumber,
  toDayNumber,
} from './calendar-date.js';
import {
  getColumnIndexForDate,
  getDateFromPositionOnGantt,
  getItemPositionWidth,
  getNumberOfDaysBetweenTwoDates,
  getNumberOfDaysInMonth,
  getPositionFromDate,
  getScrollWidth,
  getWeekNumberByDate,
} from './helpers.js';
import { ganttViews } from './index.js';
import { getMonthsBetweenTwoDates } from './month-view.js';
import { groupMonthsToQuarters } from './quarter-view.js';
import { getWeeksBetweenTwoDates } from './week-view.js';

const TODAY = '2024-03-12';

const chart = (key: TGanttViews, data: Partial<ChartDataType['data']> = {}): ChartDataType => ({
  key,
  i18n_title: `common.${key}`,
  data: {
    startDate: TODAY,
    currentDate: TODAY,
    endDate: TODAY,
    approxFilterRange: 1,
    dayWidth: key === 'week' ? 60 : key === 'month' ? 20 : 5,
    ...data,
  },
});

/** Everything the views compute for a fixed set of inputs; compared across time zones. */
const snapshotAll = (): unknown => {
  const week = ganttViews.week.generateChart(chart('week'), null, { today: TODAY });
  const left = ganttViews.week.generateChart(week.state, 'left', { today: TODAY });
  const right = ganttViews.week.generateChart(week.state, 'right', { today: TODAY });
  const month = ganttViews.month.generateChart(chart('month', { approxFilterRange: 6 }), null, {
    today: TODAY,
  });
  const quarter = ganttViews.quarter.generateChart(
    chart('quarter', { approxFilterRange: 24 }),
    null,
    {
      today: TODAY,
    },
  );
  const santiago = ganttViews.week.generateChart(
    chart('week', { currentDate: '2024-09-08', approxFilterRange: 2 }),
    null,
    { today: '2024-09-08', startOfWeek: EStartOfTheWeek.MONDAY },
  );
  const positions = Array.from({ length: 400 }, (_, i) =>
    getPositionFromDate(
      chart('month', { startDate: '2024-01-01' }),
      formatDayNumber(toDayNumber('2024-01-01') + i),
      0,
    ),
  );
  return {
    week,
    left,
    right,
    month,
    quarter,
    quarters: groupMonthsToQuarters(quarter.payload, TODAY),
    santiago,
    positions,
  };
};

const ZONES = ['UTC', 'America/New_York', 'America/Santiago', 'Asia/Kathmandu'] as const;
const originalTz = process.env.TZ;
let baseline: unknown;

/** Proves the zone is really active, so a silently ignored TZ cannot give a false pass. */
const assertZoneActive = (zone: (typeof ZONES)[number]): void => {
  const january = new Date(2024, 0, 15).getTimezoneOffset();
  const july = new Date(2024, 6, 15).getTimezoneOffset();
  const expected: Record<(typeof ZONES)[number], [number, number]> = {
    UTC: [0, 0],
    'America/New_York': [300, 240],
    'America/Santiago': [180, 240],
    'Asia/Kathmandu': [-345, -345],
  };
  expect([january, july]).toEqual(expected[zone]);
  if (zone === 'America/Santiago') {
    // Find the local midnight that DST skips instead of trusting a remembered date.
    let skipped: string | undefined;
    for (let day = 0; day < 366 && skipped === undefined; day += 1) {
      const local = new Date(2024, 0, 1 + day);
      if (local.getHours() !== 0) skipped = formatDayNumber(toDayNumber('2024-01-01') + day);
    }
    expect(skipped).toBeDefined();
  }
  if (zone === 'America/New_York') {
    const hours = (new Date(2024, 2, 11).getTime() - new Date(2024, 2, 10).getTime()) / 3_600_000;
    expect(hours).toBe(23);
  }
};

describe.each(ZONES)('Gantt geometry with TZ=%s', (zone) => {
  beforeAll(() => {
    process.env.TZ = zone;
  });
  afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it('runs in the requested zone', () => {
    assertZoneActive(zone);
  });

  it('computes exactly what it computes in UTC', () => {
    const snapshot = snapshotAll();
    if (zone === 'UTC') baseline = snapshot;
    expect(baseline).toBeDefined();
    expect(snapshot).toEqual(baseline);
  });

  it('never puts two adjacent calendar days in one column, across every 2024 DST change', () => {
    const start = '2023-12-25';
    const data = chart('week', { startDate: start }).data;
    const grid: ChartDataType = { key: 'week', i18n_title: 'common.week', data };
    for (let i = 0; i < 400; i += 1) {
      const day = formatDayNumber(toDayNumber(start) + i);
      const next = formatDayNumber(toDayNumber(start) + i + 1);
      expect(getColumnIndexForDate(grid, next) - getColumnIndexForDate(grid, day)).toBe(1);
      expect(getPositionFromDate(grid, next, 0) - getPositionFromDate(grid, day, 0)).toBe(60);
      const a = getItemPositionWidth(grid, { start_date: day, target_date: day });
      const b = getItemPositionWidth(grid, { start_date: next, target_date: next });
      expect(a && b && a.marginLeft + a.width).toBe(b?.marginLeft);
    }
  });

  it('gives every day of a DST week its own block', () => {
    for (const anchor of ['2024-03-10', '2024-11-03', '2024-04-06', '2024-09-07', '2024-09-08']) {
      const [week] = getWeeksBetweenTwoDates(anchor, anchor, TODAY);
      const dates = week?.children?.map((d) => d.date) ?? [];
      expect(new Set(dates).size).toBe(7);
      dates.forEach((date, index) => {
        if (index > 0) expect(toDayNumber(date) - toDayNumber(dates[index - 1] ?? '')).toBe(1);
      });
      expect(dates).toContain(anchor);
    }
  });

  it('maps positions back to the same dates (property)', () => {
    const grid = chart('month', { startDate: '2024-01-01' });
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 800 }), (offset) => {
        const date = formatDayNumber(toDayNumber('2024-01-01') + offset);
        expect(getDateFromPositionOnGantt(getPositionFromDate(grid, date, 0), grid)).toBe(date);
      }),
    );
  });
});

describe('week view', () => {
  it('builds Sunday weeks around the current date', () => {
    const { state, payload, scrollWidth } = ganttViews.week.generateChart(chart('week'), null, {
      today: TODAY,
    });
    expect(payload).toHaveLength(9);
    expect(state.data.startDate).toBe('2024-02-11');
    expect(state.data.endDate).toBe('2024-04-13');
    expect(scrollWidth).toBe(63 * 60);
    expect(payload.filter((w) => w.today).map((w) => w.startDate)).toEqual(['2024-03-10']);
    const todayWeek = payload.find((w) => w.today);
    expect(todayWeek?.children?.filter((d) => d.today).map((d) => d.date)).toEqual([TODAY]);
    expect(todayWeek?.children?.[0]?.title).toBe('Su 10');
    expect(todayWeek?.title).toBe('Mar 2024');
  });

  it('labels a week that spans two months', () => {
    const [week] = getWeeksBetweenTwoDates('2024-03-31', '2024-03-31', TODAY);
    expect(week?.title).toBe('Mar 2024 - Apr 2024');
    expect(week?.startMonth).toBe(2);
    expect(week?.endMonth).toBe(3);
  });

  it('honours the start of the week', () => {
    const [week] = getWeeksBetweenTwoDates(TODAY, TODAY, TODAY, true, EStartOfTheWeek.MONDAY);
    expect(week?.startDate).toBe('2024-03-11');
    expect(week?.children?.[0]?.dayData.shortTitle).toBe('mon');
    expect(week?.children?.[0]?.day).toBe(1);
  });

  it('extends to the left and right', () => {
    const base = ganttViews.week.generateChart(chart('week'), null, { today: TODAY });
    const left = ganttViews.week.generateChart(base.state, 'left', { today: TODAY });
    expect(left.state.data.startDate).toBe('2023-12-31');
    expect(left.state.data.endDate).toBe('2024-04-13');
    expect(left.payload.at(-1)?.endDate).toBe('2024-02-10');
    expect(left.scrollWidth).toBe(42 * 60);

    const right = ganttViews.week.generateChart(base.state, 'right', { today: TODAY });
    expect(right.state.data.startDate).toBe('2024-02-11');
    expect(right.state.data.endDate).toBe('2024-05-04');
    expect(right.payload[0]?.startDate).toBe('2024-04-14');
    expect(right.scrollWidth).toBe(21 * 60);

    const merged = ganttViews.week.mergeRenderPayloads(left.payload, base.payload);
    expect(merged).toHaveLength(left.payload.length + base.payload.length);
  });

  it('does not mutate its input chart', () => {
    const input = chart('week');
    const copy = structuredClone(input);
    ganttViews.week.generateChart(input, null, { today: TODAY });
    expect(input).toEqual(copy);
  });

  it('throws at the year-9999 edge instead of writing a 5-digit year', () => {
    expect(() =>
      ganttViews.week.generateChart(chart('week', { currentDate: '9999-12-01' }), null, {
        today: TODAY,
      }),
    ).toThrow(CalendarDateError);
    expect(() => getWeeksBetweenTwoDates('9999-12-30', '9999-12-31', TODAY)).toThrow(
      CalendarDateError,
    );
  });

  it('works in years 0000-0099', () => {
    const weeks = getWeeksBetweenTwoDates('0050-06-15', '0050-06-30', '0050-06-20');
    expect(weeks[0]?.startYear).toBe(50);
    expect(weeks[0]?.startDate.startsWith('0050-06')).toBe(true);
    expect(weeks.some((w) => w.today)).toBe(true);
  });
});

describe('month view', () => {
  it('builds months and week rows', () => {
    const { state, payload, scrollWidth } = ganttViews.month.generateChart(chart('month'), null, {
      today: TODAY,
    });
    expect(payload.months.map((m) => `${m.year}-${m.month}`)).toEqual([
      '2024-1',
      '2024-2',
      '2024-3',
    ]);
    expect(payload.months.map((m) => m.days)).toEqual([29, 31, 30]);
    expect(payload.months.find((m) => m.today)?.title).toBe('march 2024');
    expect(payload.weeks.every((w) => w.children === undefined)).toBe(true);
    expect(state.data.startDate).toBe('2024-02-11');
    expect(state.data.endDate).toBe('2024-04-13');
    expect(scrollWidth).toBe(63 * 20);
  });

  it('merges payloads without duplicates', () => {
    const base = ganttViews.month.generateChart(chart('month'), null, { today: TODAY });
    const merged = ganttViews.month.mergeRenderPayloads(base.payload, base.payload);
    expect(merged).toEqual(base.payload);
  });

  it('extends to the left', () => {
    const base = ganttViews.month.generateChart(chart('month'), null, { today: TODAY });
    const left = ganttViews.month.generateChart(base.state, 'left', { today: TODAY });
    // The first visible week starts on Sunday 2023-12-31, so December 2023 gets a header too.
    expect(left.payload.months.map((m) => [m.year, m.month])).toEqual([
      [2023, 11],
      [2024, 0],
      [2024, 1],
    ]);
    expect(left.state.data.startDate).toBe('2023-12-31');
  });
});

describe('quarter view', () => {
  it('builds whole months and groups them into quarters', () => {
    const { state, payload, scrollWidth } = ganttViews.quarter.generateChart(
      chart('quarter', { currentDate: '2024-05-20', approxFilterRange: 2 }),
      null,
      { today: TODAY },
    );
    expect(payload.map((m) => m.month)).toEqual([2, 3, 4, 5]);
    expect(state.data.startDate).toBe('2024-03-01');
    expect(state.data.endDate).toBe('2024-06-30');
    expect(scrollWidth).toBe(122 * 5);
    const quarters = groupMonthsToQuarters(payload, TODAY);
    expect(quarters.map((q) => [q.title, q.children.length, q.today])).toEqual([
      ['Jan - Mar 2024', 1, true],
      ['Apr - Jun 2024', 3, false],
    ]);
  });

  it('extends right by half the range', () => {
    const base = ganttViews.quarter.generateChart(
      chart('quarter', { currentDate: '2024-05-20', approxFilterRange: 2 }),
      null,
      { today: TODAY },
    );
    const right = ganttViews.quarter.generateChart(base.state, 'right', { today: TODAY });
    expect(right.payload.map((m) => m.month)).toEqual([6]);
    expect(right.state.data.endDate).toBe('2024-07-31');
    expect(right.scrollWidth).toBe(31 * 5);
  });
});

describe('block geometry', () => {
  const grid = chart('month', { startDate: '2024-03-01' });

  it('positions and sizes blocks', () => {
    expect(
      getItemPositionWidth(grid, { start_date: '2024-03-10', target_date: '2024-03-12' }),
    ).toEqual({
      marginLeft: 180,
      width: 60,
    });
    expect(
      getItemPositionWidth(grid, { start_date: undefined, target_date: '2024-03-10' }),
    ).toEqual({
      marginLeft: 180 - DEFAULT_BLOCK_WIDTH + 20,
      width: DEFAULT_BLOCK_WIDTH,
    });
    expect(
      getItemPositionWidth(grid, { start_date: '2024-03-10', target_date: undefined }),
    ).toEqual({
      marginLeft: 180,
      width: DEFAULT_BLOCK_WIDTH,
    });
    expect(
      getItemPositionWidth(grid, { start_date: undefined, target_date: undefined }),
    ).toBeUndefined();
    expect(
      getItemPositionWidth(grid, { start_date: 'garbage', target_date: '2024-03-10' }),
    ).toEqual({
      marginLeft: 140,
      width: DEFAULT_BLOCK_WIDTH,
    });
  });

  it('reads offsetless and offset timestamps by their written date', () => {
    expect(
      getItemPositionWidth(grid, {
        start_date: '2024-03-10T23:59:59.999',
        target_date: '2024-03-12T00:00:00-03:00',
      }),
    ).toEqual({ marginLeft: 180, width: 60 });
  });

  it('keeps offsetWidth on the chart start date (Plane returned 0 there)', () => {
    expect(getPositionFromDate(grid, '2024-03-01', 7)).toBe(7);
  });

  it('rejects invalid chart settings', () => {
    expect(() => getPositionFromDate(chart('month', { dayWidth: 0 }), TODAY, 0)).toThrow(
      RangeError,
    );
    expect(() => getPositionFromDate(chart('month', { dayWidth: Number.NaN }), TODAY, 0)).toThrow(
      RangeError,
    );
    expect(() =>
      getPositionFromDate(chart('month', { startDate: '2024-02-30' }), TODAY, 0),
    ).toThrow(CalendarDateError);
  });

  it('returns undefined for a position outside the supported years', () => {
    const edge = chart('week', { startDate: '9999-12-31' });
    expect(getDateFromPositionOnGantt(120, edge)).toBeUndefined();
    expect(getDateFromPositionOnGantt(Number.NaN, edge)).toBeUndefined();
  });
});

describe('helpers', () => {
  it('ports the Plane helpers', () => {
    expect(getNumberOfDaysInMonth(1, 2024)).toBe(29);
    expect(getNumberOfDaysInMonth(12, 2023)).toBe(31);
    expect(getNumberOfDaysBetweenTwoDates('2024-03-12', '2024-03-01')).toBe(11);
    expect(getWeekNumberByDate('2024-01-01')).toBe(1);
    expect(getWeekNumberByDate('2024-01-07')).toBe(2);
    expect(getWeekNumberByDate('2024-12-31')).toBe(53);
  });

  it('builds view settings from a supplied date, never the clock', () => {
    const views = createGanttViews('2024-03-12T09:00:00');
    expect(views.map((v) => [v.key, v.data.dayWidth, v.data.currentDate])).toEqual([
      ['week', 60, TODAY],
      ['month', 20, TODAY],
      ['quarter', 5, TODAY],
    ]);
    expect(currentViewDataWithView(TODAY)?.key).toBe('month');
    expect(formatDayNumber(addDays(toDayNumber(TODAY), 1))).toBe('2024-03-13');
  });
});

describe('review regressions', () => {
  it('month headers cover every visible week-aligned day', () => {
    const base = ganttViews.month.generateChart(chart('month'), null, { today: TODAY });
    const left = ganttViews.month.generateChart(base.state, 'left', { today: TODAY });
    const right = ganttViews.month.generateChart(base.state, 'right', { today: TODAY });
    const merged = ganttViews.month.mergeRenderPayloads(
      ganttViews.month.mergeRenderPayloads(left.payload, base.payload),
      right.payload,
    );
    const headers = new Set(merged.months.map((m) => `${m.year}-${m.month}`));
    for (const week of merged.weeks) {
      for (let day = week.startDayNumber; day <= week.endDayNumber; day += 1) {
        const { year, month } = calendarDateFromDayNumber(day);
        expect(headers.has(`${year}-${month - 1}`), formatDayNumber(day)).toBe(true);
      }
    }
    // Each result alone also covers its own visible columns.
    for (const result of [base, left, right]) {
      const own = new Set(result.payload.months.map((m) => `${m.year}-${m.month}`));
      const first = toDayNumber(result.state.data.startDate);
      const visibleStart = result === right ? toDayNumber(base.state.data.endDate) + 1 : first;
      const visibleEnd =
        result === left
          ? toDayNumber(base.state.data.startDate) - 1
          : toDayNumber(result.state.data.endDate);
      for (let day = visibleStart; day <= visibleEnd; day += 1) {
        const { year, month } = calendarDateFromDayNumber(day);
        expect(own.has(`${year}-${month - 1}`), formatDayNumber(day)).toBe(true);
      }
    }
  });

  it('quarter view extends by one whole month on each side for approxFilterRange 1', () => {
    const base = ganttViews.quarter.generateChart(
      chart('quarter', { approxFilterRange: 1 }),
      null,
      {
        today: TODAY,
      },
    );
    expect(base.payload.map((m) => [m.year, m.month])).toEqual([
      [2024, 1],
      [2024, 2],
    ]);
    const left = ganttViews.quarter.generateChart(base.state, 'left', { today: TODAY });
    expect(left.payload.map((m) => [m.year, m.month])).toEqual([[2024, 0]]);
    expect(left.state.data.startDate).toBe('2024-01-01');
    expect(left.scrollWidth).toBe(31 * 5);
    const right = ganttViews.quarter.generateChart(base.state, 'right', { today: TODAY });
    expect(right.payload.map((m) => [m.year, m.month])).toEqual([[2024, 3]]);
    expect(right.state.data.endDate).toBe('2024-04-30');
    expect(right.scrollWidth).toBe(30 * 5);

    // A chart that starts in January extends left into December (it used to add nothing).
    const january = ganttViews.quarter.generateChart(
      chart('quarter', { currentDate: '2024-02-15', approxFilterRange: 1 }),
      null,
      { today: TODAY },
    );
    expect(january.state.data.startDate).toBe('2024-01-01');
    const december = ganttViews.quarter.generateChart(january.state, 'left', { today: TODAY });
    expect(december.payload.map((m) => [m.year, m.month])).toEqual([[2023, 11]]);
  });

  it('rejects a block whose start is after its target', () => {
    const chartData = chart('month', { startDate: '2024-03-01' });
    expect(() =>
      getItemPositionWidth(chartData, { start_date: '2024-03-12', target_date: '2024-03-10' }),
    ).toThrow(RangeError);
    expect(
      getItemPositionWidth(chartData, { start_date: '2024-03-10', target_date: '2024-03-12' }),
    ).toEqual({ marginLeft: 9 * 20, width: 3 * 20 });
    expect(
      getItemPositionWidth(chartData, { start_date: '2024-03-10', target_date: '2024-03-10' }),
    ).toEqual({ marginLeft: 9 * 20, width: 20 });
  });

  it('getScrollWidth rejects a zero, negative or non-finite day width', () => {
    for (const dayWidth of [0, -20, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => getScrollWidth('2024-03-01', '2024-03-02', dayWidth), String(dayWidth)).toThrow(
        RangeError,
      );
    }
    expect(getScrollWidth('2024-03-01', '2024-03-02', 20)).toBe(40);
  });

  it('returns no weeks or months for an inverted range', () => {
    expect(getWeeksBetweenTwoDates('2024-03-12', '2024-03-11', TODAY)).toEqual([]);
    expect(getMonthsBetweenTwoDates('2024-03-12', '2024-03-11', TODAY)).toEqual([]);
    expect(getWeeksBetweenTwoDates('2024-03-12', '2024-01-01', TODAY)).toEqual([]);
    expect(getMonthsBetweenTwoDates('2024-03-12', '2024-01-01', TODAY)).toEqual([]);
    expect(getWeeksBetweenTwoDates('2024-03-12', '2024-03-12', TODAY)).toHaveLength(1);
    expect(getMonthsBetweenTwoDates('2024-03-12', '2024-03-12', TODAY)).toHaveLength(1);
  });
});
