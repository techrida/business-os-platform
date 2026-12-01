/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): apps/web/components/gantt-chart/views/week-view.ts.
// Modified for Business OS, 2026-12: weeks step by whole calendar days (Plane added 6 * 24 h of
// milliseconds, which lands on the wrong day across a DST change); `today` comes from the caller;
// block dates are `YYYY-MM-DD` strings plus day numbers; an empty range returns an empty payload
// instead of throwing on `filteredDates[0]`; `getWeeksBetweenTwoDates` returns no weeks when the start
// is after the end (it checked after moving the start back to the week start, so it returned one).

import { generateWeeks, monthData } from '../constants/gantt.js';
import type {
  ChartDataType,
  IDayBlock,
  IGanttChartResult,
  IWeekBlock,
  TGanttChartSide,
} from '../types/gantt.js';
import { EStartOfTheWeek } from '../types/state.js';
import {
  addDays,
  addMonths,
  calendarDateFromDayNumber,
  formatDayNumber,
  startOfMonthOffset,
  toDayNumber,
  weekdayOfDayNumber,
} from './calendar-date.js';
import type { CalendarDateInput, DayNumber } from './calendar-date.js';
import { assertChartData, getScrollWidth, getWeekNumberByDate } from './helpers.js';

export interface IGanttViewOptions {
  /** The caller's current calendar date; marks the `today` blocks. */
  today: CalendarDateInput;
  /** Date to extend the chart towards when `side` is `'left'` or `'right'`. */
  targetDate?: CalendarDateInput;
  startOfWeek?: EStartOfTheWeek;
}

const populateDaysForWeek = (
  weekStart: DayNumber,
  today: DayNumber,
  startOfWeek: EStartOfTheWeek,
): IDayBlock[] => {
  const weekDays = generateWeeks(startOfWeek);
  return weekDays.map((dayData, index) => {
    const dayNumber = addDays(weekStart, index);
    return {
      date: formatDayNumber(dayNumber),
      dayNumber,
      day: weekdayOfDayNumber(dayNumber),
      dayData,
      title: `${dayData.abbreviation} ${calendarDateFromDayNumber(dayNumber).day}`,
      today: dayNumber === today,
    };
  });
};

/** Weeks (starting on `startOfWeek`) that overlap `startDate..endDate`; none when start > end. */
export const getWeeksBetweenTwoDates = (
  startDate: CalendarDateInput,
  endDate: CalendarDateInput,
  today: CalendarDateInput,
  shouldPopulateDaysForWeek = true,
  startOfWeek: EStartOfTheWeek = EStartOfTheWeek.SUNDAY,
): IWeekBlock[] => {
  const end = toDayNumber(endDate);
  const todayDay = toDayNumber(today);
  const start = toDayNumber(startDate);
  const weeks: IWeekBlock[] = [];
  // Checked before aligning: the aligned start can fall before an end that is before the start.
  if (start > end) return weeks;

  // Move back to the start of the week.
  let current = addDays(start, -((weekdayOfDayNumber(start) + 7 - startOfWeek) % 7));

  while (current <= end) {
    const weekEnd = addDays(current, 6);
    const startParts = calendarDateFromDayNumber(current);
    const endParts = calendarDateFromDayNumber(weekEnd);
    const startMonth = startParts.month - 1;
    const endMonth = endParts.month - 1;
    const weekNumber = getWeekNumberByDate(current);
    const startTitle = `${monthData(startMonth).abbreviation} ${startParts.year}`;

    const week: IWeekBlock = {
      weekNumber,
      weekData: { shortTitle: `w${weekNumber}`, title: `Week ${weekNumber}` },
      title:
        startMonth === endMonth
          ? startTitle
          : `${startTitle} - ${monthData(endMonth).abbreviation} ${endParts.year}`,
      startMonth,
      startYear: startParts.year,
      endMonth,
      endYear: endParts.year,
      startDate: formatDayNumber(current),
      endDate: formatDayNumber(weekEnd),
      startDayNumber: current,
      endDayNumber: weekEnd,
      today: todayDay >= current && todayDay <= weekEnd,
    };
    if (shouldPopulateDaysForWeek)
      week.children = populateDaysForWeek(current, todayDay, startOfWeek);
    weeks.push(week);

    if (weekEnd >= end) break;
    current = addDays(current, 7);
  }

  return weeks;
};

/** The from/to dates Plane passes to its range generators for each side. */
export const getGenerationRange = (
  chart: ChartDataType,
  side: TGanttChartSide,
  range: number,
  targetDate: CalendarDateInput | undefined,
): { from: DayNumber; to: DayNumber } => {
  const { currentDate, startDate, endDate } = chart.data;
  if (side === null) {
    const current = toDayNumber(currentDate);
    return { from: addMonths(current, -range), to: addMonths(current, range) };
  }
  if (side === 'left') {
    const chartStart = toDayNumber(startDate);
    const anchor = targetDate === undefined ? chartStart : toDayNumber(targetDate);
    return { from: startOfMonthOffset(anchor, -range), to: addDays(chartStart, -1) };
  }
  const chartEnd = toDayNumber(endDate);
  const anchor = targetDate === undefined ? chartEnd : toDayNumber(targetDate);
  return { from: addDays(chartEnd, 1), to: startOfMonthOffset(anchor, range) };
};

const generateWeekChart = (
  weekPayload: ChartDataType,
  side: TGanttChartSide,
  options: IGanttViewOptions,
): IGanttChartResult<IWeekBlock[]> => {
  assertChartData(weekPayload);
  const range = Math.trunc(weekPayload.data.approxFilterRange) || 6;
  const { from, to } = getGenerationRange(weekPayload, side, range, options.targetDate);
  const startOfWeek = options.startOfWeek ?? EStartOfTheWeek.SUNDAY;
  const filteredDates =
    from <= to
      ? getWeeksBetweenTwoDates(
          formatDayNumber(from),
          formatDayNumber(to),
          options.today,
          true,
          startOfWeek,
        )
      : [];

  const firstWeek = filteredDates[0];
  const lastWeek = filteredDates[filteredDates.length - 1];
  if (!firstWeek || !lastWeek) return { state: weekPayload, payload: [], scrollWidth: 0 };

  let startDate: string;
  let endDate: string;
  let state: ChartDataType;
  if (side === null) {
    startDate = firstWeek.startDate;
    endDate = lastWeek.endDate;
    state = { ...weekPayload, data: { ...weekPayload.data, startDate, endDate } };
  } else if (side === 'left') {
    startDate = firstWeek.startDate;
    endDate = formatDayNumber(to);
    state = { ...weekPayload, data: { ...weekPayload.data, startDate } };
  } else {
    startDate = formatDayNumber(from);
    endDate = lastWeek.endDate;
    state = { ...weekPayload, data: { ...weekPayload.data, endDate } };
  }

  return {
    state,
    payload: filteredDates,
    scrollWidth: getScrollWidth(startDate, endDate, weekPayload.data.dayWidth),
  };
};

const mergeWeekRenderPayloads = (a: IWeekBlock[], b: IWeekBlock[]): IWeekBlock[] => [...a, ...b];

export const weekView = {
  generateChart: generateWeekChart,
  mergeRenderPayloads: mergeWeekRenderPayloads,
};
