// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import * as pmCore from '../index.js';
import {
  CALENDAR_LAYOUTS,
  DAYS_LIST,
  DRAG_ALLOWED_GROUPS,
  ISSUE_DISPLAY_FILTERS_BY_LAYOUT,
  ISSUE_GROUP_BY_OPTIONS,
  ISSUE_GROUP_BY_TO_SERVER_OPTIONS,
  ISSUE_LAYOUTS,
  ISSUE_ORDER_BY_OPTIONS,
  ISSUE_PRIORITIES,
  ISSUE_PRIORITY_FILTERS,
  MONTHS_LIST,
  OPERATOR_LABELS_MAP,
  OPERATOR_OPTIONS,
  REVERSE_RELATIONS,
  SPREADSHEET_PROPERTY_LIST,
  STATE_GROUPS,
  STATE_GROUP_KEYS,
  datePreview,
  generateWeeks,
  months,
  quarters,
  weeks,
} from './index.js';
import {
  EIssueLayoutTypes,
  EStartOfTheWeek,
  MULTI_VALUE_OPERATORS,
  SUPPORTED_OPERATORS,
  WORK_ITEM_FILTER_PROPERTY_KEYS,
} from '../types/index.js';
import { WORK_ITEM_FILTER_SCHEMA } from '../rich-filters/index.js';

describe('layouts', () => {
  it('has one entry per layout type', () => {
    expect(ISSUE_LAYOUTS.map((l) => l.key)).toEqual([
      EIssueLayoutTypes.LIST,
      EIssueLayoutTypes.KANBAN,
      EIssueLayoutTypes.CALENDAR,
      EIssueLayoutTypes.SPREADSHEET,
      EIssueLayoutTypes.GANTT,
    ]);
    expect(Object.keys(ISSUE_DISPLAY_FILTERS_BY_LAYOUT).sort()).toEqual([
      'calendar',
      'gantt',
      'kanban',
      'list',
      'spreadsheet',
    ]);
    expect(Object.keys(CALENDAR_LAYOUTS)).toEqual(['month', 'week']);
  });
});

describe('state groups and priorities', () => {
  it('lists every state group once, keyed by itself', () => {
    expect(Object.keys(STATE_GROUPS).sort()).toEqual([...STATE_GROUP_KEYS].sort());
    for (const key of STATE_GROUP_KEYS) expect(STATE_GROUPS[key].key).toBe(key);
  });

  it('lists priorities in severity order, matching the filter list', () => {
    const keys = ISSUE_PRIORITIES.map((p) => p.key);
    expect(keys).toEqual(['urgent', 'high', 'medium', 'low', 'none']);
    expect(ISSUE_PRIORITY_FILTERS.map((p) => p.key)).toEqual(keys);
    expect(WORK_ITEM_FILTER_SCHEMA.priority.allowedValues).toEqual(keys);
    expect(WORK_ITEM_FILTER_SCHEMA.state_group.allowedValues).toEqual(STATE_GROUP_KEYS);
  });
});

describe('grouping, ordering and display', () => {
  it('maps every group-by option except none to a server field', () => {
    for (const option of ISSUE_GROUP_BY_OPTIONS) {
      if (option.key !== null) expect(ISSUE_GROUP_BY_TO_SERVER_OPTIONS[option.key]).toBeTruthy();
    }
    expect(DRAG_ALLOWED_GROUPS).toContain('state');
    expect(ISSUE_ORDER_BY_OPTIONS[0]?.key).toBe('sort_order');
    expect(new Set(SPREADSHEET_PROPERTY_LIST).size).toBe(SPREADSHEET_PROPERTY_LIST.length);
  });
});

describe('rich-filter operators', () => {
  it('labels every supported operator', () => {
    expect(SUPPORTED_OPERATORS).toEqual(['exact', 'in', 'range']);
    expect(MULTI_VALUE_OPERATORS).toEqual(['in', 'range']);
    for (const operator of SUPPORTED_OPERATORS) expect(OPERATOR_LABELS_MAP[operator]).toBeTruthy();
    expect(OPERATOR_OPTIONS.map((o) => o.label)).toEqual(['is', 'is any of', 'between']);
  });

  it('has a schema entry for every work-item filter property', () => {
    expect(Object.keys(WORK_ITEM_FILTER_SCHEMA).sort()).toEqual(
      [...WORK_ITEM_FILTER_PROPERTY_KEYS].sort(),
    );
  });
});

describe('calendar and Gantt data', () => {
  it('has 12 months, 7 days and 4 quarters', () => {
    expect(months).toHaveLength(12);
    expect(weeks).toHaveLength(7);
    expect(quarters).toHaveLength(4);
    expect(Object.keys(MONTHS_LIST)).toHaveLength(12);
    expect(Object.keys(DAYS_LIST)).toHaveLength(7);
  });

  it('rotates weekdays to the start of the week', () => {
    expect(generateWeeks(EStartOfTheWeek.MONDAY).map((d) => d.key)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(generateWeeks().map((d) => d.key)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('previews dates with a 4-digit year and no clock', () => {
    expect(datePreview('2024-03-05')).toBe('Mar 5, 2024');
    expect(datePreview({ year: 7, month: 9, day: 1 })).toBe('Sept 1, 0007');
  });

  it('keeps relations symmetric', () => {
    for (const [relation, reverse] of Object.entries(REVERSE_RELATIONS)) {
      expect(REVERSE_RELATIONS[reverse]).toBe(relation);
    }
  });
});

describe('package entry point', () => {
  it('exports every area', () => {
    for (const name of [
      'createConditionNode',
      'validateFilterExpression',
      'toExternalFilter',
      'serializeFilterExpression',
      'sortOrderBetween',
      'rebalanceSortOrders',
      'ganttViews',
      'calendarDaysBetween',
      'STATE_GROUPS',
      'ISSUE_LAYOUTS',
      'FILTER_NODE_TYPE',
    ]) {
      expect(pmCore).toHaveProperty(name);
    }
  });
});
