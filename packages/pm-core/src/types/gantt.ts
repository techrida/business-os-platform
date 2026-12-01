/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/types/src/layout/gantt.ts, and the
// block interfaces of apps/web/components/gantt-chart/views/{week-view,month-view,quarter-view}.ts.
// Modified for Business OS, 2026-12: chart and block dates are `YYYY-MM-DD` strings plus integer day
// numbers instead of local-time `Date` objects, `today` is a flag computed from a caller-supplied date,
// and `any` fields are `unknown`.

export enum EGanttBlockType {
  EPIC = 'epic',
  PROJECT = 'project',
  ISSUE = 'issue',
}

export interface IGanttBlock<TData = unknown> {
  data: TData;
  id: string;
  name: string;
  position?: {
    marginLeft: number;
    width: number;
  };
  sort_order: number | undefined;
  start_date: string | undefined;
  target_date: string | undefined;
  meta?: Record<string, unknown>;
}

export interface IBlockUpdateData {
  sort_order?: {
    destinationIndex: number;
    newSortOrder: number;
    sourceIndex: number;
  };
  start_date?: string;
  target_date?: string;
  meta?: Record<string, unknown>;
}

export interface IBlockUpdateDependencyData {
  id: string;
  start_date?: string;
  target_date?: string;
  meta?: Record<string, unknown>;
}

export type TGanttViews = 'week' | 'month' | 'quarter';

export interface WeekMonthDataType {
  key: number;
  shortTitle: string;
  title: string;
  abbreviation: string;
}

/** Chart window. All dates are `YYYY-MM-DD`. */
export interface ChartDataTypeData {
  startDate: string;
  currentDate: string;
  endDate: string;
  approxFilterRange: number;
  dayWidth: number;
}

export interface ChartDataType {
  key: TGanttViews;
  i18n_title: string;
  data: ChartDataTypeData;
}

export interface IDayBlock {
  /** `YYYY-MM-DD`. */
  date: string;
  dayNumber: number;
  /** Day of the week, 0 = Sunday. */
  day: number;
  dayData: WeekMonthDataType;
  title: string;
  today: boolean;
}

export interface IWeekBlock {
  children?: IDayBlock[];
  weekNumber: number;
  weekData: {
    shortTitle: string;
    title: string;
  };
  title: string;
  /** `YYYY-MM-DD` of the first day of the week. */
  startDate: string;
  /** `YYYY-MM-DD` of the last day of the week. */
  endDate: string;
  startDayNumber: number;
  endDayNumber: number;
  /** 0-based month. */
  startMonth: number;
  startYear: number;
  /** 0-based month. */
  endMonth: number;
  endYear: number;
  today: boolean;
}

export interface IMonthBlock {
  today: boolean;
  /** 0-based month. */
  month: number;
  days: number;
  monthData: WeekMonthDataType;
  title: string;
  year: number;
}

export interface IMonthView {
  months: IMonthBlock[];
  weeks: IWeekBlock[];
}

export interface IQuarterMonthBlock {
  children: IMonthBlock[];
  quarterNumber: number;
  shortTitle: string;
  title: string;
  year: number;
  today: boolean;
}

/** Which side of the current chart window to extend; `null` builds the window around `currentDate`. */
export type TGanttChartSide = null | 'left' | 'right';

export interface IGanttChartResult<TPayload> {
  state: ChartDataType;
  payload: TPayload;
  scrollWidth: number;
}
