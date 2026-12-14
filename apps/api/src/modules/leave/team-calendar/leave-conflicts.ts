import { Injectable } from '@nestjs/common';
import type { LeaveConflict } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';

export interface LeaveConflictQuery {
  /** Caller's key for the answer map (a request id, or 'preview'). */
  key: string;
  /** The employee's login. `null` (no login) gives no conflict: work items and projects are assigned to users. */
  userId: string | null;
  startDate: string;
  endDate: string;
}

export interface DueWorkItem {
  userId: string;
  projectId: string;
  projectName: string;
  itemName: string;
  targetDate: string;
}

export interface ManagedProject {
  userId: string;
  projectId: string;
  projectCode: string;
  projectName: string;
}

/** Most conflicts kept per request; the rest are dropped so the stored JSON stays small. */
export const MAX_CONFLICTS_PER_REQUEST = 20;

/** Pure: the conflicts of one leave, from rows already loaded. */
export function matchConflicts(
  query: LeaveConflictQuery,
  items: readonly DueWorkItem[],
  projects: readonly ManagedProject[],
): LeaveConflict[] {
  void query;
  void items;
  void projects;
  throw new Error('not implemented');
}

@Injectable()
export class LeaveConflictsService {
  conflictsFor(
    tx: DbTransaction,
    scope: TxScope,
    query: Omit<LeaveConflictQuery, 'key'>,
  ): Promise<LeaveConflict[]> {
    void tx;
    void scope;
    void query;
    throw new Error('not implemented');
  }

  conflictsForMany(
    tx: DbTransaction,
    scope: TxScope,
    queries: readonly LeaveConflictQuery[],
  ): Promise<Map<string, LeaveConflict[]>> {
    void tx;
    void scope;
    void queries;
    throw new Error('not implemented');
  }
}
