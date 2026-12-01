// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import { DEFAULT_BLOCK_WIDTH } from '../constants/gantt.js';
import type { ChartDataType } from '../types/gantt.js';
import {
  getAddBlockDates,
  getBlockBoxDuringDrag,
  getBlockDragDelta,
  shouldUpdateHalfBlock,
} from './block-geometry.js';
import type { IBlockDragInput } from './block-geometry.js';
import { CalendarDateError } from './calendar-date.js';
import { getItemPositionWidth } from './helpers.js';

const base: IBlockDragInput = {
  direction: 'move',
  mouseX: 0,
  dayWidth: 20,
  initial: { marginLeft: 100, width: 60, offsetX: 10 },
  previous: { marginLeft: 100, width: 60 },
  hasStartDate: true,
  hasTargetDate: true,
};

describe('getBlockBoxDuringDrag', () => {
  it('snaps a move to whole days', () => {
    expect(getBlockBoxDuringDrag({ ...base, mouseX: 157 })).toEqual({ marginLeft: 140, width: 60 });
  });

  it('resizes from the left, keeping the right edge', () => {
    expect(getBlockBoxDuringDrag({ ...base, direction: 'left', mouseX: 61 })).toEqual({
      marginLeft: 60,
      width: 100,
    });
    expect(
      getBlockBoxDuringDrag({ ...base, direction: 'left', mouseX: 61, hasTargetDate: false }),
    ).toEqual({ marginLeft: 60, width: DEFAULT_BLOCK_WIDTH });
  });

  it('resizes from the right', () => {
    expect(getBlockBoxDuringDrag({ ...base, direction: 'right', mouseX: 205 })).toEqual({
      marginLeft: 100,
      width: 100,
    });
    expect(
      getBlockBoxDuringDrag({ ...base, direction: 'right', mouseX: 205, hasStartDate: false }),
    ).toEqual({ marginLeft: 200 - DEFAULT_BLOCK_WIDTH, width: DEFAULT_BLOCK_WIDTH });
  });

  it('refuses a block narrower than one day', () => {
    expect(getBlockBoxDuringDrag({ ...base, direction: 'right', mouseX: 105 })).toBeNull();
    expect(getBlockBoxDuringDrag({ ...base, direction: 'left', mouseX: 175 })).toBeNull();
  });

  it('rejects a bad day width', () => {
    expect(() => getBlockBoxDuringDrag({ ...base, dayWidth: 0 })).toThrow(RangeError);
  });
});

describe('drag helpers', () => {
  it('computes snapped deltas from the stored box', () => {
    expect(
      getBlockDragDelta({ marginLeft: 140, width: 60 }, { marginLeft: 100, width: 60 }, 20),
    ).toEqual({
      deltaLeft: 40,
      deltaWidth: 0,
    });
    expect(getBlockDragDelta({ marginLeft: 20, width: 40 }, undefined, 20)).toEqual({
      deltaLeft: 20,
      deltaWidth: 40,
    });
  });

  it('flags half-block updates', () => {
    expect(shouldUpdateHalfBlock('left', false, true)).toBe(true);
    expect(shouldUpdateHalfBlock('right', true, false)).toBe(true);
    expect(shouldUpdateHalfBlock('move', false, false)).toBe(false);
    expect(shouldUpdateHalfBlock('left', true, false)).toBe(false);
  });
});

describe('getAddBlockDates', () => {
  const chart = (startDate: string): ChartDataType => ({
    key: 'month',
    i18n_title: 'common.month',
    data: {
      startDate,
      currentDate: startDate,
      endDate: startDate,
      approxFilterRange: 6,
      dayWidth: 20,
    },
  });

  it('starts in the clicked column and lasts a day, or a week in the quarter view', () => {
    expect(getAddBlockDates(chart('2024-03-09'), 40, 'month')).toEqual({
      start_date: '2024-03-11',
      target_date: '2024-03-11',
    });
    expect(getAddBlockDates(chart('2024-11-01'), 45, 'quarter')).toEqual({
      start_date: '2024-11-03',
      target_date: '2024-11-09',
    });
  });

  it('guards the year-9999 edge', () => {
    // A one-day block on the last supported day fits; anything reaching past it throws.
    expect(getAddBlockDates(chart('9999-12-31'), 0, 'month')).toEqual({
      start_date: '9999-12-31',
      target_date: '9999-12-31',
    });
    expect(() => getAddBlockDates(chart('9999-12-31'), 20, 'month')).toThrow(CalendarDateError);
    expect(() => getAddBlockDates(chart('9999-12-31'), 0, 'quarter')).toThrow(CalendarDateError);
  });

  it('gives dates that getItemPositionWidth draws one column wide, or seven in the quarter view', () => {
    const dayWidth = 20;
    for (const [view, days] of [
      ['month', 1],
      ['quarter', 7],
    ] as const) {
      const chartData: ChartDataType = {
        key: view,
        i18n_title: `common.${view}`,
        data: {
          startDate: '2024-03-01',
          currentDate: '2024-03-01',
          endDate: '2024-03-31',
          approxFilterRange: 6,
          dayWidth,
        },
      };
      const dates = getAddBlockDates(chartData, 45, view);
      expect(getItemPositionWidth(chartData, dates), view).toEqual({
        marginLeft: 2 * dayWidth,
        width: days * dayWidth,
      });
    }
  });
});

describe('day width checks', () => {
  it('getBlockDragDelta rejects a zero, negative or non-finite day width', () => {
    for (const dayWidth of [0, -20, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        () => getBlockDragDelta({ marginLeft: 40, width: 40 }, undefined, dayWidth),
        String(dayWidth),
      ).toThrow(RangeError);
    }
    expect(getBlockDragDelta({ marginLeft: 40, width: 40 }, undefined, 20)).toEqual({
      deltaLeft: 40,
      deltaWidth: 40,
    });
  });
});
