import { Injectable } from '@nestjs/common';
import type { LeaveConflict } from '@bos/contracts';
import {
  pmStates,
  pmWorkItemAssignees,
  pmWorkItems,
  projects as projectTable,
  scoped,
} from '@bos/db';
import { and, eq, gte, inArray, isNotNull, isNull, lte, notInArray } from 'drizzle-orm';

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
  if (query.userId === null) return [];

  const due = items
    .filter(
      (item) =>
        item.userId === query.userId &&
        query.startDate <= item.targetDate &&
        item.targetDate <= query.endDate,
    )
    .map((item) => ({
      kind: 'work_item_due' as const,
      projectId: item.projectId,
      projectName: item.projectName,
      date: item.targetDate,
      detail: `${item.itemName} is due on ${item.targetDate}`,
    }))
    .sort(
      (a, b) =>
        compareText(a.date ?? '', b.date ?? '') ||
        compareText(a.projectName, b.projectName) ||
        compareText(a.detail, b.detail),
    );

  const managed = projects
    .filter((project) => project.userId === query.userId)
    .map((project) => ({
      kind: 'project_manager_away' as const,
      projectId: project.projectId,
      projectName: project.projectName,
      date: null,
      detail: `Project manager of ${project.projectCode} ${project.projectName}`,
    }))
    .sort((a, b) => compareText(a.projectName, b.projectName));

  return [...due, ...managed].slice(0, MAX_CONFLICTS_PER_REQUEST);
}

@Injectable()
export class LeaveConflictsService {
  conflictsFor(
    tx: DbTransaction,
    scope: TxScope,
    query: Omit<LeaveConflictQuery, 'key'>,
  ): Promise<LeaveConflict[]> {
    return this.conflictsForMany(tx, scope, [{ ...query, key: 'one' }]).then(
      (answers) => answers.get('one') ?? [],
    );
  }

  async conflictsForMany(
    tx: DbTransaction,
    scope: TxScope,
    queries: readonly LeaveConflictQuery[],
  ): Promise<Map<string, LeaveConflict[]>> {
    const answer = new Map<string, LeaveConflict[]>();
    const users = [
      ...new Set(queries.flatMap((query) => (query.userId === null ? [] : [query.userId]))),
    ];
    if (users.length === 0) {
      for (const query of queries) answer.set(query.key, []);
      return answer;
    }

    const relevantQueries = queries.filter((query) => query.userId !== null);
    const from = relevantQueries.reduce(
      (earliest, query) => (query.startDate < earliest ? query.startDate : earliest),
      relevantQueries[0]!.startDate,
    );
    const to = relevantQueries.reduce(
      (latest, query) => (query.endDate > latest ? query.endDate : latest),
      relevantQueries[0]!.endDate,
    );

    const itemRowsPromise = tx
      .select({
        userId: pmWorkItemAssignees.userId,
        projectId: pmWorkItems.projectId,
        projectName: projectTable.name,
        itemName: pmWorkItems.name,
        targetDate: pmWorkItems.targetDate,
      })
      .from(pmWorkItemAssignees)
      .innerJoin(
        pmWorkItems,
        and(
          eq(pmWorkItems.tenantId, pmWorkItemAssignees.tenantId),
          eq(pmWorkItems.organizationId, pmWorkItemAssignees.organizationId),
          eq(pmWorkItems.id, pmWorkItemAssignees.workItemId),
          eq(pmWorkItems.projectId, pmWorkItemAssignees.projectId),
        ),
      )
      .innerJoin(
        pmStates,
        and(
          eq(pmStates.tenantId, pmWorkItems.tenantId),
          eq(pmStates.organizationId, pmWorkItems.organizationId),
          eq(pmStates.id, pmWorkItems.stateId),
        ),
      )
      .innerJoin(
        projectTable,
        and(
          eq(projectTable.tenantId, pmWorkItems.tenantId),
          eq(projectTable.organizationId, pmWorkItems.organizationId),
          eq(projectTable.id, pmWorkItems.projectId),
        ),
      )
      .where(
        scoped(scope).where(
          pmWorkItemAssignees,
          and(
            inArray(pmWorkItemAssignees.userId, users),
            isNull(pmWorkItems.archivedAt),
            notInArray(pmStates.group, ['completed', 'cancelled']),
            isNotNull(pmWorkItems.targetDate),
            gte(pmWorkItems.targetDate, from),
            lte(pmWorkItems.targetDate, to),
            notInArray(projectTable.status, ['completed', 'cancelled']),
          ),
        ),
      );

    const projectRowsPromise = tx
      .select({
        userId: projectTable.projectManagerUserId,
        projectId: projectTable.id,
        projectCode: projectTable.code,
        projectName: projectTable.name,
      })
      .from(projectTable)
      .where(
        scoped(scope).where(
          projectTable,
          and(inArray(projectTable.projectManagerUserId, users), eq(projectTable.status, 'active')),
        ),
      );

    const [itemRows, projectRows] = await Promise.all([itemRowsPromise, projectRowsPromise]);
    const items: DueWorkItem[] = itemRows.flatMap((row) =>
      row.targetDate === null ? [] : [{ ...row, targetDate: row.targetDate }],
    );
    const managedProjects: ManagedProject[] = projectRows;

    for (const query of queries)
      answer.set(query.key, matchConflicts(query, items, managedProjects));
    return answer;
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
