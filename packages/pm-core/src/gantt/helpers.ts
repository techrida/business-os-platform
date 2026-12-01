/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): apps/web/components/gantt-chart/views/helpers.ts.
// The block drag and add-block math of apps/web/components/gantt-chart/helpers/ is in block-geometry.ts.
// Modified for Business OS, 2026-12: dates are integer day numbers and `YYYY-MM-DD` strings, so no
// result depends on the process time zone or DST; inputs are never mutated (Plane called `setHours` on
// the chart's start date); `getPositionFromDate` keeps `offsetWidth` when the day difference is 0
// (Plane returned 0 there); invalid chart settings throw `RangeError`; `getItemPositionWidth` throws
// `RangeError` for a block whose start is after its target (Plane drew it with `Math.abs` from the
// start); every function that takes a day width rejects a zero, negative or non-finite one.

import { DEFAULT_BLOCK_WIDTH } from '../constants/gantt.js';
import type { ChartDataType, IGanttBlock } from '../types/gantt.js';
import {
  addDays,
  dayNumberFromParts,
  daysInMonth,
  formatDayNumber,
  parseDayNumber,
  toDayNumber,
  weekdayOfDayNumber,
} from './calendar-date.js';
import type { CalendarDateInput, DayNumber } from './calendar-date.js';

/** Plane's `generateDate(day, month, year)`: day number of a 0-based month, with overflow. */
export const generateDate = (day: number, month: number, year: number): DayNumber =>
  dayNumberFromParts(year, month, day);

/** Days in a 0-based month. */
export const getNumberOfDaysInMonth = (month: number, year: number): number => {
  const { year: y, month: m } = normalizeMonth(year, month);
  return daysInMonth(y, m);
};

const normalizeMonth = (year: number, monthIndex: number): { year: number; month: number } => {
  const total = year * 12 + monthIndex;
  const y = Math.floor(total / 12);
  return { year: y, month: total - y * 12 + 1 };
};

/**
 * Plane's week number: weeks counted from the Sunday on or before 1 January of the date's year.
 */
export const getWeekNumberByDate = (date: CalendarDateInput | DayNumber): number => {
  const dayNumber = typeof date === 'number' ? date : toDayNumber(date);
  const year = Number(formatDayNumber(dayNumber).slice(0, 4));
  const firstDayOfYear = dayNumberFromParts(year, 0, 1);
  const weekStart = firstDayOfYear - weekdayOfDayNumber(firstDayOfYear);
  return Math.floor((dayNumber - weekStart) / 7) + 1;
};

/** Plane's `getNumberOfDaysBetweenTwoDates`: `startDate - endDate` in whole calendar days. */
export const getNumberOfDaysBetweenTwoDates = (
  startDate: CalendarDateInput,
  endDate: CalendarDateInput,
): number => toDayNumber(startDate) - toDayNumber(endDate);

/** Throws `RangeError` unless `dayWidth` is a positive, finite number of pixels. */
export const assertDayWidth = (dayWidth: number): void => {
  if (!Number.isFinite(dayWidth) || dayWidth <= 0) {
    throw new RangeError('Gantt dayWidth must be a positive finite number');
  }
};

/** Throws `RangeError` unless the chart has valid dates and a positive, finite day width. */
export const assertChartData = (chartData: ChartDataType): void => {
  const { dayWidth, approxFilterRange, startDate, endDate, currentDate } = chartData.data;
  assertDayWidth(dayWidth);
  if (!Number.isFinite(approxFilterRange) || approxFilterRange < 0) {
    throw new RangeError('Gantt approxFilterRange must be a non-negative finite number');
  }
  toDayNumber(startDate);
  toDayNumber(endDate);
  toDayNumber(currentDate);
};

/**
 * Zero-based column of a date on the chart. Each calendar day is its own column, so two adjacent days
 * never share one, whatever the time zone or DST rules.
 */
export const getColumnIndexForDate = (chartData: ChartDataType, date: CalendarDateInput): number =>
  toDayNumber(date) - toDayNumber(chartData.data.startDate);

/** Date (`YYYY-MM-DD`) under a horizontal position on the chart. */
export const getDateFromPositionOnGantt = (
  position: number,
  chartData: ChartDataType,
  offsetDays = 0,
): string | undefined => {
  assertChartData(chartData);
  if (!Number.isFinite(position) || !Number.isInteger(offsetDays)) return undefined;
  const numberOfDaysSinceStart = Math.round(position / chartData.data.dayWidth) + offsetDays;
  try {
    return formatDayNumber(addDays(toDayNumber(chartData.data.startDate), numberOfDaysSinceStart));
  } catch {
    return undefined;
  }
};

/** Horizontal position of a date: days since the chart start times the day width, plus `offsetWidth`. */
export const getPositionFromDate = (
  chartData: ChartDataType,
  date: CalendarDateInput,
  offsetWidth: number,
): number => {
  assertChartData(chartData);
  return getColumnIndexForDate(chartData, date) * chartData.data.dayWidth + offsetWidth;
};

const blockDay = (value: string | undefined): DayNumber | undefined => {
  if (value === undefined) return undefined;
  return parseDayNumber(value) ?? undefined;
};

/**
 * Position and width of a block, whose start and target days are both drawn (inclusive). A block with
 * only a target date is drawn `DEFAULT_BLOCK_WIDTH` wide and ends on that date; a block with only a
 * start date begins there. Unparseable dates count as missing. Throws `RangeError` when the start is
 * after the target.
 */
export const getItemPositionWidth = (
  chartData: ChartDataType,
  itemData: Pick<IGanttBlock, 'start_date' | 'target_date'>,
): { marginLeft: number; width: number } | undefined => {
  assertChartData(chartData);
  const itemStart = blockDay(itemData.start_date);
  const itemTarget = blockDay(itemData.target_date);
  const { dayWidth } = chartData.data;
  const startColumn = toDayNumber(chartData.data.startDate);

  if (itemStart === undefined) {
    if (itemTarget === undefined) return undefined;
    return {
      marginLeft: (itemTarget - startColumn) * dayWidth - DEFAULT_BLOCK_WIDTH + dayWidth,
      width: DEFAULT_BLOCK_WIDTH,
    };
  }
  if (itemTarget !== undefined && itemStart > itemTarget) {
    throw new RangeError('Gantt block start date is after its target date');
  }
  const width =
    itemTarget === undefined ? DEFAULT_BLOCK_WIDTH : (itemTarget - itemStart + 1) * dayWidth;
  return { marginLeft: (itemStart - startColumn) * dayWidth, width };
};

/** Total chart width in pixels for an inclusive date range. Throws `RangeError` for a bad `dayWidth`. */
export const getScrollWidth = (
  startDate: CalendarDateInput,
  endDate: CalendarDateInput,
  dayWidth: number,
): number => {
  assertDayWidth(dayWidth);
  return (Math.abs(getNumberOfDaysBetweenTwoDates(startDate, endDate)) + 1) * dayWidth;
};
