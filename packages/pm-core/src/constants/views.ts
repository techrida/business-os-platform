/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/constants/src/{calendar,views,filter}.ts.
// Modified for Business OS, 2026-12: collected into one module; values unchanged.

import { EStartOfTheWeek, EViewAccess } from '../types/state.js';
import type { TCalendarLayouts } from '../types/view-props.js';

// -------- CALENDAR --------

/** Months keyed 1-12. */
export const MONTHS_LIST: {
  readonly [monthNumber: number]: { shortTitle: string; title: string };
} = {
  1: { shortTitle: 'Jan', title: 'January' },
  2: { shortTitle: 'Feb', title: 'February' },
  3: { shortTitle: 'Mar', title: 'March' },
  4: { shortTitle: 'Apr', title: 'April' },
  5: { shortTitle: 'May', title: 'May' },
  6: { shortTitle: 'Jun', title: 'June' },
  7: { shortTitle: 'Jul', title: 'July' },
  8: { shortTitle: 'Aug', title: 'August' },
  9: { shortTitle: 'Sep', title: 'September' },
  10: { shortTitle: 'Oct', title: 'October' },
  11: { shortTitle: 'Nov', title: 'November' },
  12: { shortTitle: 'Dec', title: 'December' },
};

/** Weekdays keyed 1-7, Sunday first. */
export const DAYS_LIST: {
  readonly [dayIndex: number]: { shortTitle: string; title: string; value: EStartOfTheWeek };
} = {
  1: { shortTitle: 'Sun', title: 'Sunday', value: EStartOfTheWeek.SUNDAY },
  2: { shortTitle: 'Mon', title: 'Monday', value: EStartOfTheWeek.MONDAY },
  3: { shortTitle: 'Tue', title: 'Tuesday', value: EStartOfTheWeek.TUESDAY },
  4: { shortTitle: 'Wed', title: 'Wednesday', value: EStartOfTheWeek.WEDNESDAY },
  5: { shortTitle: 'Thu', title: 'Thursday', value: EStartOfTheWeek.THURSDAY },
  6: { shortTitle: 'Fri', title: 'Friday', value: EStartOfTheWeek.FRIDAY },
  7: { shortTitle: 'Sat', title: 'Saturday', value: EStartOfTheWeek.SATURDAY },
};

export const CALENDAR_LAYOUTS: {
  readonly [layout in TCalendarLayouts]: { key: TCalendarLayouts; title: string };
} = {
  month: { key: 'month', title: 'Month layout' },
  week: { key: 'week', title: 'Week layout' },
};

// -------- VIEWS --------

export const VIEW_ACCESS_SPECIFIERS: readonly { key: EViewAccess; i18n_label: string }[] = [
  { key: EViewAccess.PUBLIC, i18n_label: 'common.access.public' },
  { key: EViewAccess.PRIVATE, i18n_label: 'common.access.private' },
];

export const VIEW_SORTING_KEY_OPTIONS = [
  { key: 'name', i18n_label: 'project_view.sort_by.name' },
  { key: 'created_at', i18n_label: 'project_view.sort_by.created_at' },
  { key: 'updated_at', i18n_label: 'project_view.sort_by.updated_at' },
] as const;

export const VIEW_SORT_BY_OPTIONS = [
  { key: 'asc', i18n_label: 'common.order_by.asc' },
  { key: 'desc', i18n_label: 'common.order_by.desc' },
] as const;

// -------- RELATIVE DATE FILTERS --------

export enum E_SORT_ORDER {
  ASC = 'asc',
  DESC = 'desc',
}

export const DATE_AFTER_FILTER_OPTIONS = [
  { name: '1 week from now', value: '1_weeks;after;fromnow' },
  { name: '2 weeks from now', value: '2_weeks;after;fromnow' },
  { name: '1 month from now', value: '1_months;after;fromnow' },
  { name: '2 months from now', value: '2_months;after;fromnow' },
] as const;

export const DATE_BEFORE_FILTER_OPTIONS = [
  { name: '1 week ago', value: '1_weeks;before;fromnow' },
  { name: '2 weeks ago', value: '2_weeks;before;fromnow' },
  { name: '1 month ago', i18n_name: 'date_filters.1_month_ago', value: '1_months;before;fromnow' },
] as const;

export const PROJECT_CREATED_AT_FILTER_OPTIONS = [
  { name: 'Today', value: 'today;custom;custom' },
  { name: 'Yesterday', value: 'yesterday;custom;custom' },
  { name: 'Last 7 days', value: 'last_7_days;custom;custom' },
  { name: 'Last 30 days', value: 'last_30_days;custom;custom' },
] as const;
