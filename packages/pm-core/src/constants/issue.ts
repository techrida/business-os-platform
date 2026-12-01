/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/constants/src/issue/{common,filter,layout}.ts
// and packages/constants/src/spreadsheet.ts.
// Modified for Business OS, 2026-12: only the layout, priority, grouping, ordering and display-property
// constants; the Tailwind `className` of the priority filters is dropped; the group-by server maps are
// `as const` objects instead of enums (one Plane enum repeats a value); page- and store-specific filter
// tables that depend on Plane's store types are not ported.

import type { TIssuePriorities } from '../types/state.js';
import { EIssueLayoutTypes } from '../types/view-props.js';
import type {
  IIssueDisplayProperties,
  TIssueGroupByOptions,
  TIssueOrderByOptions,
} from '../types/view-props.js';

export const ALL_ISSUES = 'All Issues';

export const SPREADSHEET_SELECT_GROUP = 'spreadsheet-issues';

// -------- LAYOUTS --------

export type TIssueLayout = 'list' | 'kanban' | 'calendar' | 'spreadsheet' | 'gantt';

export type TIssueLayoutMap = Record<
  EIssueLayoutTypes,
  {
    key: EIssueLayoutTypes;
    i18n_title: string;
    i18n_label: string;
  }
>;

export const SITES_ISSUE_LAYOUTS: readonly {
  key: TIssueLayout;
  titleTranslationKey: string;
  icon: string;
}[] = [
  { key: 'list', icon: 'List', titleTranslationKey: 'issue.layouts.list' },
  { key: 'kanban', icon: 'Kanban', titleTranslationKey: 'issue.layouts.kanban' },
];

export const ISSUE_LAYOUT_MAP: TIssueLayoutMap = {
  [EIssueLayoutTypes.LIST]: {
    key: EIssueLayoutTypes.LIST,
    i18n_title: 'issue.layouts.title.list',
    i18n_label: 'issue.layouts.list',
  },
  [EIssueLayoutTypes.KANBAN]: {
    key: EIssueLayoutTypes.KANBAN,
    i18n_title: 'issue.layouts.title.kanban',
    i18n_label: 'issue.layouts.kanban',
  },
  [EIssueLayoutTypes.CALENDAR]: {
    key: EIssueLayoutTypes.CALENDAR,
    i18n_title: 'issue.layouts.title.calendar',
    i18n_label: 'issue.layouts.calendar',
  },
  [EIssueLayoutTypes.SPREADSHEET]: {
    key: EIssueLayoutTypes.SPREADSHEET,
    i18n_title: 'issue.layouts.title.spreadsheet',
    i18n_label: 'issue.layouts.spreadsheet',
  },
  [EIssueLayoutTypes.GANTT]: {
    key: EIssueLayoutTypes.GANTT,
    i18n_title: 'issue.layouts.title.gantt',
    i18n_label: 'issue.layouts.gantt',
  },
};

export const ISSUE_LAYOUTS: readonly {
  key: EIssueLayoutTypes;
  i18n_title: string;
  i18n_label: string;
}[] = Object.values(ISSUE_LAYOUT_MAP);

// -------- PRIORITIES --------

export const ISSUE_PRIORITIES: readonly { key: TIssuePriorities; title: string }[] = [
  { key: 'urgent', title: 'Urgent' },
  { key: 'high', title: 'High' },
  { key: 'medium', title: 'Medium' },
  { key: 'low', title: 'Low' },
  { key: 'none', title: 'None' },
];

export type TIssueFilterPriorityObject = {
  key: TIssuePriorities;
  titleTranslationKey: string;
  /** Material Symbols icon name. */
  icon: string;
};

export const ISSUE_PRIORITY_FILTERS: readonly TIssueFilterPriorityObject[] = [
  { key: 'urgent', titleTranslationKey: 'issue.priority.urgent', icon: 'error' },
  { key: 'high', titleTranslationKey: 'issue.priority.high', icon: 'signal_cellular_alt' },
  {
    key: 'medium',
    titleTranslationKey: 'issue.priority.medium',
    icon: 'signal_cellular_alt_2_bar',
  },
  { key: 'low', titleTranslationKey: 'issue.priority.low', icon: 'signal_cellular_alt_1_bar' },
  { key: 'none', titleTranslationKey: 'common.none', icon: 'block' },
];

// -------- GROUPING AND ORDERING --------

export const ISSUE_GROUP_BY_TO_SERVER_OPTIONS = {
  state: 'state_id',
  priority: 'priority',
  labels: 'labels__id',
  'state_detail.group': 'state__group',
  assignees: 'assignees__id',
  cycle: 'cycle_id',
  module: 'issue_module__module_id',
  target_date: 'target_date',
  project: 'project_id',
  created_by: 'created_by',
  team_project: 'project_id',
} as const satisfies Record<Exclude<TIssueGroupByOptions, null>, string>;

export const ISSUE_GROUP_BY_SERVER_TO_PROPERTY = {
  state_id: 'state_id',
  priority: 'priority',
  labels__id: 'label_ids',
  state__group: 'state__group',
  assignees__id: 'assignee_ids',
  cycle_id: 'cycle_id',
  issue_module__module_id: 'module_ids',
  target_date: 'target_date',
  project_id: 'project_id',
  created_by: 'created_by',
} as const;

export const SERVER_GROUP_BY_TO_FILTER_OPTIONS = {
  state_id: 'state',
  priority: 'priority',
  labels__id: 'labels',
  state__group: 'state_group',
  assignees__id: 'assignees',
  cycle_id: 'cycle',
  issue_module__module_id: 'module',
  target_date: 'target_date',
  project_id: 'project',
  created_by: 'created_by',
} as const;

export const DRAG_ALLOWED_GROUPS: readonly TIssueGroupByOptions[] = [
  'state',
  'priority',
  'assignees',
  'labels',
  'module',
  'cycle',
];

export const ISSUE_GROUP_BY_OPTIONS: readonly {
  key: TIssueGroupByOptions;
  titleTranslationKey: string;
}[] = [
  { key: 'state', titleTranslationKey: 'common.states' },
  { key: 'state_detail.group', titleTranslationKey: 'common.state_groups' },
  { key: 'priority', titleTranslationKey: 'common.priority' },
  { key: 'team_project', titleTranslationKey: 'common.team_project' },
  { key: 'project', titleTranslationKey: 'common.project' },
  { key: 'cycle', titleTranslationKey: 'common.cycle' },
  { key: 'module', titleTranslationKey: 'common.module' },
  { key: 'labels', titleTranslationKey: 'common.labels' },
  { key: 'assignees', titleTranslationKey: 'common.assignees' },
  { key: 'created_by', titleTranslationKey: 'common.created_by' },
  { key: null, titleTranslationKey: 'common.none' },
];

export const ISSUE_ORDER_BY_OPTIONS: readonly {
  key: TIssueOrderByOptions;
  titleTranslationKey: string;
}[] = [
  { key: 'sort_order', titleTranslationKey: 'common.order_by.manual' },
  { key: '-created_at', titleTranslationKey: 'common.order_by.last_created' },
  { key: '-updated_at', titleTranslationKey: 'common.order_by.last_updated' },
  { key: 'start_date', titleTranslationKey: 'common.order_by.start_date' },
  { key: 'target_date', titleTranslationKey: 'common.order_by.due_date' },
  { key: '-priority', titleTranslationKey: 'common.priority' },
];

// -------- DISPLAY PROPERTIES --------

export const ISSUE_DISPLAY_PROPERTIES_KEYS: readonly (keyof IIssueDisplayProperties)[] = [
  'assignee',
  'start_date',
  'due_date',
  'labels',
  'key',
  'priority',
  'state',
  'sub_issue_count',
  'link',
  'attachment_count',
  'estimate',
  'created_on',
  'updated_on',
  'modules',
  'cycle',
  'issue_type',
];

export const SUB_ISSUES_DISPLAY_PROPERTIES_KEYS: readonly (keyof IIssueDisplayProperties)[] = [
  'key',
  'assignee',
  'start_date',
  'due_date',
  'priority',
  'state',
];

export const ISSUE_DISPLAY_PROPERTIES: readonly {
  key: keyof IIssueDisplayProperties;
  titleTranslationKey: string;
}[] = [
  { key: 'key', titleTranslationKey: 'issue.display.properties.id' },
  { key: 'assignee', titleTranslationKey: 'common.assignee' },
  { key: 'start_date', titleTranslationKey: 'common.order_by.start_date' },
  { key: 'due_date', titleTranslationKey: 'common.order_by.due_date' },
  { key: 'labels', titleTranslationKey: 'common.labels' },
  { key: 'priority', titleTranslationKey: 'common.priority' },
  { key: 'state', titleTranslationKey: 'common.state' },
  { key: 'sub_issue_count', titleTranslationKey: 'issue.display.properties.sub_issue_count' },
  { key: 'attachment_count', titleTranslationKey: 'issue.display.properties.attachment_count' },
  { key: 'link', titleTranslationKey: 'common.link' },
  { key: 'estimate', titleTranslationKey: 'common.estimate' },
  { key: 'modules', titleTranslationKey: 'common.module' },
  { key: 'cycle', titleTranslationKey: 'common.cycle' },
];

export const SPREADSHEET_PROPERTY_LIST: readonly (keyof IIssueDisplayProperties)[] = [
  'state',
  'priority',
  'assignee',
  'labels',
  'modules',
  'cycle',
  'start_date',
  'due_date',
  'estimate',
  'created_on',
  'updated_on',
  'link',
  'attachment_count',
  'sub_issue_count',
];

// -------- FILTER TYPES --------

export type TIssueFilterKeys = 'priority' | 'state' | 'labels';

export enum EIssueFilterType {
  FILTERS = 'rich_filters',
  DISPLAY_FILTERS = 'display_filters',
  DISPLAY_PROPERTIES = 'display_properties',
  KANBAN_FILTERS = 'kanban_filters',
}

export type TSupportedFilterTypeForUpdate =
  | EIssueFilterType.DISPLAY_FILTERS
  | EIssueFilterType.DISPLAY_PROPERTIES
  | EIssueFilterType.KANBAN_FILTERS;

export const ISSUE_DISPLAY_FILTERS_BY_LAYOUT: {
  readonly [key in TIssueLayout]: Record<'filters', readonly TIssueFilterKeys[]>;
} = {
  list: { filters: ['priority', 'state', 'labels'] },
  kanban: { filters: ['priority', 'state', 'labels'] },
  calendar: { filters: ['priority', 'state', 'labels'] },
  spreadsheet: { filters: ['priority', 'state', 'labels'] },
  gantt: { filters: ['priority', 'state', 'labels'] },
};
