/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/constants/src/state.ts.
// Modified for Business OS, 2026-12: adds `STATE_GROUP_KEYS`; drops the Pro upsell flag.

import type { TStateGroups } from '../types/state.js';

export type TDraggableData = {
  groupKey: TStateGroups;
  id: string;
};

export const STATE_GROUPS: {
  readonly [key in TStateGroups]: {
    key: TStateGroups;
    label: string;
    defaultStateName: string;
    color: string;
  };
} = {
  backlog: { key: 'backlog', label: 'Backlog', defaultStateName: 'Backlog', color: '#d9d9d9' },
  unstarted: { key: 'unstarted', label: 'Unstarted', defaultStateName: 'Todo', color: '#3f76ff' },
  started: { key: 'started', label: 'Started', defaultStateName: 'In Progress', color: '#f59e0b' },
  completed: { key: 'completed', label: 'Completed', defaultStateName: 'Done', color: '#16a34a' },
  cancelled: {
    key: 'cancelled',
    label: 'Canceled',
    defaultStateName: 'Cancelled',
    color: '#dc2626',
  },
};

/** State groups in workflow order. */
export const STATE_GROUP_KEYS: readonly TStateGroups[] = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'cancelled',
];

export const ARCHIVABLE_STATE_GROUPS: readonly TStateGroups[] = [
  STATE_GROUPS.completed.key,
  STATE_GROUPS.cancelled.key,
];

export const COMPLETED_STATE_GROUPS: readonly TStateGroups[] = [STATE_GROUPS.completed.key];

export const PENDING_STATE_GROUPS: readonly TStateGroups[] = [
  STATE_GROUPS.backlog.key,
  STATE_GROUPS.unstarted.key,
  STATE_GROUPS.started.key,
  STATE_GROUPS.cancelled.key,
];

export const STATE_DISTRIBUTION: {
  readonly [key in TStateGroups]: { key: TStateGroups; issues: string; points: string };
} = {
  backlog: { key: 'backlog', issues: 'backlog_issues', points: 'backlog_estimate_points' },
  unstarted: { key: 'unstarted', issues: 'unstarted_issues', points: 'unstarted_estimate_points' },
  started: { key: 'started', issues: 'started_issues', points: 'started_estimate_points' },
  completed: { key: 'completed', issues: 'completed_issues', points: 'completed_estimate_points' },
  cancelled: { key: 'cancelled', issues: 'cancelled_issues', points: 'cancelled_estimate_points' },
};

export const PROGRESS_STATE_GROUPS_DETAILS: readonly {
  key: string;
  title: string;
  color: string;
}[] = [
  { key: 'completed_issues', title: 'Completed', color: '#16A34A' },
  { key: 'started_issues', title: 'Started', color: '#F59E0B' },
  { key: 'unstarted_issues', title: 'Unstarted', color: '#3A3A3A' },
  { key: 'backlog_issues', title: 'Backlog', color: '#A3A3A3' },
];
