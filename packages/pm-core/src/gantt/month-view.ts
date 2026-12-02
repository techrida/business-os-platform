/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): apps/web/components/gantt-chart/views/month-view.ts.
// Modified for Business OS, 2026-12: calendar-day arithmetic instead of local `Date` objects, `today`
// from the caller, `startOfWeek` passed through to the week rows, lodash `cloneDeep`/`uniqBy` replaced
// by plain code, and an empty range returns an empty payload; the month headers cover every day of
// the week-aligned columns (Plane built them from the unaligned range, so a first week reaching into
// the previous month had no header there); `getMonthsBetweenTwoDates` returns no months when the start
// is after the end.

import { monthData } from '../constants/gantt.js';
import type {
  ChartDataType,
  IGanttChartResult,
  IMonthBlock,
  IMonthView,
  TGanttChartSide,
} from '../types/gantt.js';
import { EStartOfTheWeek } from '../types/state.js';
import { calendarDateFromDayNumber, formatDayNumber, toDayNumber } from './calendar-date.js';
import type { CalendarDateInput } from './calendar-date.js';
import { assertChartData, getNumberOfDaysInMonth, getScrollWidth } from './helpers.js';
import { getGenerationRange, getWeeksBetweenTwoDates } from './week-view.js';
import type { IGanttViewOptions } from './week-view.js';

/**
 * One block per month from the month of `startDate` through the month of `endDate`; none when the
 * start is after the end.
 */
export const getMonthsBetweenTwoDates = (
  startDate: CalendarDateInput,
  endDate: CalendarDateInput,
  today: CalendarDateInput,
): IMonthBlock[] => {
  const start = calendarDateFromDayNumber(toDayNumber(startDate));
  const end = calendarDateFromDayNumber(toDayNumber(endDate));
  const now = calendarDateFromDayNumber(toDayNumber(today));
  const monthBlocks: IMonthBlock[] = [];
  // Checked on the days, not the months: 2024-03-12..2024-03-11 share a month but are inverted.
  if (toDayNumber(startDate) > toDayNumber(endDate)) return monthBlocks;

  const lastIndex = end.year * 12 + end.month - 1;
  for (let index = start.year * 12 + start.month - 1; index <= lastIndex; index += 1) {
    const year = Math.floor(index / 12);
    const month = index - year * 12;
    const data = monthData(month);
    monthBlocks.push({
      year,
      month,
      monthData: data,
      title: `${data.title} ${year}`,
      days: getNumberOfDaysInMonth(month, year),
      today: now.month - 1 === month && now.year === year,
    });
  }

  return monthBlocks;
};

const generateMonthChart = (
  monthPayload: ChartDataType,
  side: TGanttChartSide,
  options: IGanttViewOptions,
): IGanttChartResult<IMonthView> => {
  assertChartData(monthPayload);
  const range = Math.trunc(monthPayload.data.approxFilterRange) || 6;
  const { from, to } = getGenerationRange(monthPayload, side, range, options.targetDate);
  const startOfWeek = options.startOfWeek ?? EStartOfTheWeek.SUNDAY;
  const weeks =
    from <= to
      ? getWeeksBetweenTwoDates(
          formatDayNumber(from),
          formatDayNumber(to),
          options.today,
          false,
          startOfWeek,
        )
      : [];

  const firstWeek = weeks[0];
  const lastWeek = weeks[weeks.length - 1];
  if (!firstWeek || !lastWeek) {
    return { state: monthPayload, payload: { months: [], weeks: [] }, scrollWidth: 0 };
  }

  let startDate: string;
  let endDate: string;
  let state: ChartDataType;
  if (side === null) {
    startDate = firstWeek.startDate;
    endDate = lastWeek.endDate;
    state = { ...monthPayload, data: { ...monthPayload.data, startDate, endDate } };
  } else if (side === 'left') {
    startDate = firstWeek.startDate;
    endDate = formatDayNumber(to);
    state = { ...monthPayload, data: { ...monthPayload.data, startDate } };
  } else {
    startDate = formatDayNumber(from);
    endDate = lastWeek.endDate;
    state = { ...monthPayload, data: { ...monthPayload.data, endDate } };
  }

  // Headers come from the visible, week-aligned columns, so every column has a month above it.
  const payload: IMonthView = {
    months: getMonthsBetweenTwoDates(startDate, endDate, options.today),
    weeks,
  };
  return {
    state,
    payload,
    scrollWidth: getScrollWidth(startDate, endDate, monthPayload.data.dayWidth),
  };
};

const uniqueBy = <T>(items: readonly T[], key: (item: T) => string): T[] => {
  const seen = new Set<string>();
  return items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

const mergeMonthRenderPayloads = (a: IMonthView, b: IMonthView): IMonthView => ({
  months: uniqueBy([...a.months, ...b.months], (block) => `${block.month}_${block.year}`),
  weeks: uniqueBy([...a.weeks, ...b.weeks], (block) => `${block.startDate}_${block.endDate}`),
});

export const monthView = {
  generateChart: generateMonthChart,
  mergeRenderPayloads: mergeMonthRenderPayloads,
};
