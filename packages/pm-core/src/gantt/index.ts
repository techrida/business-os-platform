/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): apps/web/components/gantt-chart/views/index.ts.
// Modified for Business OS, 2026-12: also exports the calendar-date core and a view lookup.

import { monthView } from './month-view.js';
import { quarterView } from './quarter-view.js';
import { weekView } from './week-view.js';

export * from './calendar-date.js';
export * from './helpers.js';
export * from './week-view.js';
export * from './month-view.js';
export * from './quarter-view.js';
export * from './block-geometry.js';

/** The chart generator for each Gantt view key. */
export const ganttViews = {
  week: weekView,
  month: monthView,
  quarter: quarterView,
} as const;
