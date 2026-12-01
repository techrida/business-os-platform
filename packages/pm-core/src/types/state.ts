/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/types/src/state.ts,
// packages/types/src/issues.ts (TIssuePriorities), packages/types/src/users.ts (EStartOfTheWeek),
// packages/types/src/views.ts (EViewAccess), packages/types/src/issues/issue_relation.ts.
// Modified for Business OS, 2026-12: collected into one module with no other Plane imports.

export type TStateGroups = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled';

export type TIssuePriorities = 'urgent' | 'high' | 'medium' | 'low' | 'none';

export type TIssueRelationTypes = 'blocking' | 'blocked_by' | 'duplicate' | 'relates_to';

export enum EStartOfTheWeek {
  SUNDAY = 0,
  MONDAY = 1,
  TUESDAY = 2,
  WEDNESDAY = 3,
  THURSDAY = 4,
  FRIDAY = 5,
  SATURDAY = 6,
}

export enum EViewAccess {
  PRIVATE,
  PUBLIC,
}
