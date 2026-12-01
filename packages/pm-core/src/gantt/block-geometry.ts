/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): the snapping math of `handleMouseMove` in
// apps/web/components/gantt-chart/helpers/blockResizables/use-gantt-resizable.ts and the date math of
// `handleButtonClick` in apps/web/components/gantt-chart/helpers/add-block.tsx.
// Modified for Business OS, 2026-12: lifted out of the React hook and component into pure functions;
// the previous block box is passed in instead of read back from the DOM style; the add-block dates use
// whole calendar days (`date-fns` `addDays` on a local `Date` before) and come back as `YYYY-MM-DD`,
// with an inclusive target, so `getItemPositionWidth` draws exactly one column (seven in the quarter
// view) where Plane's exclusive end drew one more; every day width is checked by `assertDayWidth`.

import { DEFAULT_BLOCK_WIDTH } from '../constants/gantt.js';
import type { ChartDataType, TGanttViews } from '../types/gantt.js';
import { addDays, formatDayNumber, toDayNumber } from './calendar-date.js';
import { assertChartData, assertDayWidth } from './helpers.js';

export type TBlockDragDirection = 'left' | 'right' | 'move';

export interface IBlockBox {
  marginLeft: number;
  width: number;
}

export interface IBlockDragInput {
  direction: TBlockDragDirection;
  /** Pointer x inside the chart, in pixels from the chart start. */
  mouseX: number;
  dayWidth: number;
  /** Box and pointer offset inside the block when the drag started. */
  initial: IBlockBox & { offsetX: number };
  /** Box as last drawn during this drag. */
  previous: IBlockBox;
  hasStartDate: boolean;
  hasTargetDate: boolean;
}

const snap = (value: number, dayWidth: number): number => Math.round(value / dayWidth) * dayWidth;

/**
 * The block box for a pointer position during a drag, snapped to whole days, or `null` when the block
 * would be narrower than one day (Plane skipped the update then).
 */
export const getBlockBoxDuringDrag = ({
  direction,
  mouseX,
  dayWidth,
  initial,
  previous,
  hasStartDate,
  hasTargetDate,
}: IBlockDragInput): IBlockBox | null => {
  assertDayWidth(dayWidth);
  let { width, marginLeft } = initial;

  if (direction === 'left') {
    marginLeft = snap(mouseX, dayWidth);
    const marginDelta = previous.marginLeft - marginLeft;
    // Without a target date the block snaps back to the default width.
    width = hasTargetDate ? previous.width + marginDelta : DEFAULT_BLOCK_WIDTH;
  } else if (direction === 'right') {
    width = snap(mouseX, dayWidth) - marginLeft;
    // Without a start date the block keeps the default width and ends at the pointer.
    if (!hasStartDate) {
      marginLeft = snap(mouseX, dayWidth) - DEFAULT_BLOCK_WIDTH;
      width = DEFAULT_BLOCK_WIDTH;
    }
  } else {
    marginLeft = snap(mouseX - initial.offsetX, dayWidth);
  }

  if (!Number.isFinite(width) || !Number.isFinite(marginLeft) || width < dayWidth) return null;
  return { marginLeft, width };
};

/**
 * Movement of a block from its stored box, snapped to whole days, in pixels. Throws `RangeError` for
 * a bad `dayWidth`.
 */
export const getBlockDragDelta = (
  box: IBlockBox,
  stored: IBlockBox | undefined,
  dayWidth: number,
): { deltaLeft: number; deltaWidth: number } => {
  assertDayWidth(dayWidth);
  return {
    deltaLeft: snap(box.marginLeft - (stored?.marginLeft ?? 0), dayWidth),
    deltaWidth: snap(box.width - (stored?.width ?? 0), dayWidth),
  };
};

/** Whether a drag on the missing side of a half-dated block should set that date. */
export const shouldUpdateHalfBlock = (
  direction: TBlockDragDirection,
  hasStartDate: boolean,
  hasTargetDate: boolean,
): boolean => (direction === 'left' && !hasStartDate) || (direction === 'right' && !hasTargetDate);

/**
 * Dates for a block added by clicking the chart at `buttonXPosition`: it starts in that column and
 * lasts one day (seven in the quarter view), as `YYYY-MM-DD`. The target is the last day of the block
 * (inclusive, like `getItemPositionWidth`), so a one-day block has the same start and target.
 */
export const getAddBlockDates = (
  chartData: ChartDataType,
  buttonXPosition: number,
  view: TGanttViews,
): { start_date: string; target_date: string } => {
  assertChartData(chartData);
  const { startDate, dayWidth } = chartData.data;
  const columnNumber = Math.trunc(buttonXPosition / dayWidth);
  if (!Number.isSafeInteger(columnNumber)) throw new RangeError('Invalid add-block position');
  const numberOfDays = view === 'quarter' ? 7 : 1;
  const start = addDays(toDayNumber(startDate), columnNumber);
  return {
    start_date: formatDayNumber(start),
    target_date: formatDayNumber(addDays(start, numberOfDays - 1)),
  };
};
