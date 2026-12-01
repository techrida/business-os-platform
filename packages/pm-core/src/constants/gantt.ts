/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): apps/web/components/gantt-chart/constants.ts,
// apps/web/components/gantt-chart/data/index.ts and packages/constants/src/gantt-chart.ts.
// Modified for Business OS, 2026-12: `VIEWS_LIST` is built by `createGanttViews(today)` so no chart
// reads the clock; `datePreview` takes a calendar date instead of a local `Date`; `timePreview`
// (local wall-clock hours) is not ported.

import {
  calendarDateFromDayNumber,
  normalizeCalendarDate,
  toDayNumber,
} from '../gantt/calendar-date.js';
import type { CalendarDateInput } from '../gantt/calendar-date.js';
import type { ChartDataType, TGanttViews, WeekMonthDataType } from '../types/gantt.js';
import { EStartOfTheWeek } from '../types/state.js';
import type { TIssueRelationTypes } from '../types/state.js';

export const BLOCK_HEIGHT = 44;

export const HEADER_HEIGHT = 48;

export const GANTT_BREADCRUMBS_HEIGHT = 40;

export const SIDEBAR_WIDTH = 360;

export const DEFAULT_BLOCK_WIDTH = 60;

export const GANTT_SELECT_GROUP = 'gantt-issues';

export const REVERSE_RELATIONS: { [key in TIssueRelationTypes]: TIssueRelationTypes } = {
  blocked_by: 'blocking',
  blocking: 'blocked_by',
  relates_to: 'relates_to',
  duplicate: 'duplicate',
};

export const weeks: readonly WeekMonthDataType[] = [
  { key: 0, shortTitle: 'sun', title: 'sunday', abbreviation: 'Su' },
  { key: 1, shortTitle: 'mon', title: 'monday', abbreviation: 'M' },
  { key: 2, shortTitle: 'tue', title: 'tuesday', abbreviation: 'T' },
  { key: 3, shortTitle: 'wed', title: 'wednesday', abbreviation: 'W' },
  { key: 4, shortTitle: 'thurs', title: 'thursday', abbreviation: 'Th' },
  { key: 5, shortTitle: 'fri', title: 'friday', abbreviation: 'F' },
  { key: 6, shortTitle: 'sat', title: 'saturday', abbreviation: 'Sa' },
];

export const months: readonly WeekMonthDataType[] = [
  { key: 0, shortTitle: 'jan', title: 'january', abbreviation: 'Jan' },
  { key: 1, shortTitle: 'feb', title: 'february', abbreviation: 'Feb' },
  { key: 2, shortTitle: 'mar', title: 'march', abbreviation: 'Mar' },
  { key: 3, shortTitle: 'apr', title: 'april', abbreviation: 'Apr' },
  { key: 4, shortTitle: 'may', title: 'may', abbreviation: 'May' },
  { key: 5, shortTitle: 'jun', title: 'june', abbreviation: 'Jun' },
  { key: 6, shortTitle: 'jul', title: 'july', abbreviation: 'Jul' },
  { key: 7, shortTitle: 'aug', title: 'august', abbreviation: 'Aug' },
  { key: 8, shortTitle: 'sept', title: 'september', abbreviation: 'Sept' },
  { key: 9, shortTitle: 'oct', title: 'october', abbreviation: 'Oct' },
  { key: 10, shortTitle: 'nov', title: 'november', abbreviation: 'Nov' },
  { key: 11, shortTitle: 'dec', title: 'december', abbreviation: 'Dec' },
];

export const quarters: readonly WeekMonthDataType[] = [
  { key: 0, shortTitle: 'Q1', title: 'Jan - Mar', abbreviation: 'Q1' },
  { key: 1, shortTitle: 'Q2', title: 'Apr - Jun', abbreviation: 'Q2' },
  { key: 2, shortTitle: 'Q3', title: 'Jul - Sept', abbreviation: 'Q3' },
  { key: 3, shortTitle: 'Q4', title: 'Oct - Dec', abbreviation: 'Q4' },
];

const at = <T>(list: readonly T[], index: number): T => {
  const item = list[index];
  if (item === undefined) throw new RangeError(`Index ${String(index)} is out of range`);
  return item;
};

/** Month metadata for a 0-based month. */
export const monthData = (monthIndex: number): WeekMonthDataType => at(months, monthIndex);

/** Quarter metadata for a 0-based quarter. */
export const quarterData = (quarterIndex: number): WeekMonthDataType => at(quarters, quarterIndex);

/** The seven weekdays, rotated to begin on `startOfWeek`. */
export const generateWeeks = (
  startOfWeek: EStartOfTheWeek = EStartOfTheWeek.SUNDAY,
): WeekMonthDataType[] => [...weeks.slice(startOfWeek), ...weeks.slice(0, startOfWeek)];

export const charCapitalize = (word: string): string =>
  `${word.charAt(0).toUpperCase()}${word.substring(1)}`;

export const bindZero = (value: number): string => (value > 9 ? `${value}` : `0${value}`);

/** `Jan 5, 2024` for a calendar date. */
export const datePreview = (date: CalendarDateInput): string => {
  const { year, month, day } = calendarDateFromDayNumber(toDayNumber(date));
  return `${charCapitalize(monthData(month - 1).shortTitle)} ${day}, ${String(year).padStart(4, '0')}`;
};

/** Per-view zoom settings from Plane's `VIEWS_LIST`, without dates. */
export const GANTT_VIEW_SETTINGS: Readonly<
  Record<TGanttViews, { i18n_title: string; approxFilterRange: number; dayWidth: number }>
> = {
  week: { i18n_title: 'common.week', approxFilterRange: 4, dayWidth: 60 },
  month: { i18n_title: 'common.month', approxFilterRange: 6, dayWidth: 20 },
  quarter: { i18n_title: 'common.quarter', approxFilterRange: 24, dayWidth: 5 },
};

export const GANTT_VIEW_KEYS: readonly TGanttViews[] = ['week', 'month', 'quarter'];

/** Plane's `VIEWS_LIST`, with every date set to `today` (`YYYY-MM-DD`). */
export const createGanttViews = (today: CalendarDateInput): ChartDataType[] => {
  const date = normalizeCalendarDate(today);
  return GANTT_VIEW_KEYS.map((key) => {
    const settings = GANTT_VIEW_SETTINGS[key];
    return {
      key,
      i18n_title: settings.i18n_title,
      data: {
        startDate: date,
        currentDate: date,
        endDate: date,
        approxFilterRange: settings.approxFilterRange,
        dayWidth: settings.dayWidth,
      },
    };
  });
};

/** Plane's `currentViewDataWithView`. */
export const currentViewDataWithView = (
  today: CalendarDateInput,
  view: TGanttViews = 'month',
): ChartDataType | undefined => createGanttViews(today).find((viewData) => viewData.key === view);
