/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): apps/web/components/gantt-chart/views/quarter-view.ts.
// Modified for Business OS, 2026-12: calendar-day arithmetic instead of local `Date` objects, `today`
// from the caller, an empty range returns an empty payload, and quarters keep their input order; a
// side extension adds whole months, half the range but at least one, the same on both sides (Plane
// added `range / 2` months and truncated, so a range of 1 added nothing on the right).

import { quarterData } from '../constants/gantt.js';
import type {
  ChartDataType,
  IGanttChartResult,
  IMonthBlock,
  IQuarterMonthBlock,
  TGanttChartSide,
} from '../types/gantt.js';
import {
  addDays,
  calendarDateFromDayNumber,
  dayNumberFromParts,
  formatDayNumber,
  toDayNumber,
} from './calendar-date.js';
import type { CalendarDateInput, DayNumber } from './calendar-date.js';
import { assertChartData, getScrollWidth } from './helpers.js';
import { getMonthsBetweenTwoDates } from './month-view.js';
import type { IGanttViewOptions } from './week-view.js';

/** Day `day` of the month `monthOffset` whole months from the month of `dayNumber`. */
const monthStart = (dayNumber: DayNumber, monthOffset: number, day: number): DayNumber => {
  const { year, month } = calendarDateFromDayNumber(dayNumber);
  return dayNumberFromParts(year, month - 1 + monthOffset, day);
};

const generateQuarterChart = (
  quarterPayload: ChartDataType,
  side: TGanttChartSide,
  options: IGanttViewOptions,
): IGanttChartResult<IMonthBlock[]> => {
  assertChartData(quarterPayload);
  const range = Math.trunc(quarterPayload.data.approxFilterRange) || 12;
  const { currentDate, startDate: chartStartDate, endDate: chartEndDate } = quarterPayload.data;
  // Months added on one side when the chart is extended.
  const sideMonths = Math.max(1, Math.trunc(range / 2));

  let from: DayNumber;
  let to: DayNumber;
  if (side === null) {
    const current = toDayNumber(currentDate);
    from = monthStart(current, -range, 1);
    to = monthStart(current, range, 0);
  } else if (side === 'left') {
    const chartStart = toDayNumber(chartStartDate);
    const anchor = options.targetDate === undefined ? chartStart : toDayNumber(options.targetDate);
    from = monthStart(anchor, -sideMonths, 1);
    to = monthStart(chartStart, -1, 1);
  } else {
    const chartEnd = toDayNumber(chartEndDate);
    const anchor = options.targetDate === undefined ? chartEnd : toDayNumber(options.targetDate);
    from = monthStart(chartEnd, 1, 1);
    to = monthStart(anchor, sideMonths, 1);
  }

  const filteredDates =
    from <= to
      ? getMonthsBetweenTwoDates(formatDayNumber(from), formatDayNumber(to), options.today)
      : [];
  const firstMonth = filteredDates[0];
  const lastMonth = filteredDates[filteredDates.length - 1];
  if (!firstMonth || !lastMonth) return { state: quarterPayload, payload: [], scrollWidth: 0 };

  const firstMonthStart = formatDayNumber(dayNumberFromParts(firstMonth.year, firstMonth.month, 1));
  const lastMonthEnd = formatDayNumber(dayNumberFromParts(lastMonth.year, lastMonth.month + 1, 0));

  let startDate: string;
  let endDate: string;
  let state: ChartDataType;
  if (side === null) {
    startDate = firstMonthStart;
    endDate = lastMonthEnd;
    state = { ...quarterPayload, data: { ...quarterPayload.data, startDate, endDate } };
  } else if (side === 'left') {
    startDate = firstMonthStart;
    endDate = formatDayNumber(addDays(toDayNumber(chartStartDate), -1));
    state = { ...quarterPayload, data: { ...quarterPayload.data, startDate } };
  } else {
    startDate = formatDayNumber(addDays(toDayNumber(chartEndDate), 1));
    endDate = lastMonthEnd;
    state = { ...quarterPayload, data: { ...quarterPayload.data, endDate } };
  }

  return {
    state,
    payload: filteredDates,
    scrollWidth: getScrollWidth(startDate, endDate, quarterPayload.data.dayWidth),
  };
};

const mergeQuarterRenderPayloads = (a: IMonthBlock[], b: IMonthBlock[]): IMonthBlock[] => [
  ...a,
  ...b,
];

/** Groups month blocks into quarters, each with its months as children. */
export const groupMonthsToQuarters = (
  monthBlocks: readonly IMonthBlock[],
  today: CalendarDateInput,
): IQuarterMonthBlock[] => {
  const now = calendarDateFromDayNumber(toDayNumber(today));
  const todayQuarterNumber = Math.floor((now.month - 1) / 3);
  const quartersMap = new Map<string, IQuarterMonthBlock>();

  for (const monthBlock of monthBlocks) {
    const { month, year } = monthBlock;
    const quarterNumber = Math.floor(month / 3);
    const quarterKey = `Q${quarterNumber}-${year}`;
    const existing = quartersMap.get(quarterKey);
    if (existing) {
      existing.children.push(monthBlock);
      continue;
    }
    const data = quarterData(quarterNumber);
    quartersMap.set(quarterKey, {
      children: [monthBlock],
      quarterNumber,
      shortTitle: data.shortTitle,
      title: `${data.title} ${year}`,
      year,
      today: todayQuarterNumber === quarterNumber && now.year === year,
    });
  }

  return [...quartersMap.values()];
};

export const quarterView = {
  generateChart: generateQuarterChart,
  mergeRenderPayloads: mergeQuarterRenderPayloads,
};
