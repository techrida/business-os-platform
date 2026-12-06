// The "My tasks" and "Timesheets" tiles of the work summary (P7 unit H10). Both belong to the login, so they show
// whether or not the caller has an employee record.
import { pmStates, pmWorkItemAssignees, pmWorkItems, scoped, timesheetEntries } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx } from '../../platform/db/tx';
import type { MyWorkProvider, MyWorkTile } from './work-summary.ports';

/** The Sunday that starts the week of `day` (AD, YYYY-MM-DD). Nepal's working week starts on Sunday. */
export function weekStartOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}

/** "12.50" -> "12.5", "8.00" -> "8", "0" -> "0". */
export function trimHours(value: string): string {
  if (!value.includes('.')) return value;
  return value.replace(/0+$/, '').replace(/\.$/, '');
}

@Injectable()
export class TasksTileProvider implements MyWorkProvider {
  readonly key = 'tasks' as const;

  constructor(@Inject(DB) private readonly db: Db) {}

  async summaryFor(principal: Principal, _employeeId: string | null): Promise<MyWorkTile | null> {
    if (!can(principal, 'pm.work_item.read').allowed) return null;
    const { scope, actor } = requestTx();
    const today = kathmanduDateString(new Date());
    const [row] = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await tx
          .select({
            open: sql<number>`count(*)`.mapWith(Number),
            overdue:
              sql<number>`count(*) filter (where ${pmWorkItems.targetDate} < ${today})`.mapWith(
                Number,
              ),
          })
          .from(pmWorkItems)
          .innerJoin(
            pmWorkItemAssignees,
            and(
              eq(pmWorkItemAssignees.tenantId, pmWorkItems.tenantId),
              eq(pmWorkItemAssignees.organizationId, pmWorkItems.organizationId),
              eq(pmWorkItemAssignees.workItemId, pmWorkItems.id),
            ),
          )
          .innerJoin(
            pmStates,
            and(eq(pmStates.tenantId, pmWorkItems.tenantId), eq(pmStates.id, pmWorkItems.stateId)),
          )
          .where(
            scoped(scope).where(
              pmWorkItems,
              and(
                eq(pmWorkItemAssignees.userId, principal.userId),
                inArray(pmStates.group, ['backlog', 'unstarted', 'started']),
                isNull(pmWorkItems.archivedAt),
              ),
            ),
          ),
      READ_ONLY,
    );
    const open = row?.open ?? 0;
    const overdue = row?.overdue ?? 0;
    return {
      key: 'tasks',
      title: 'My tasks',
      headline: open === 0 ? 'Nothing open' : `${open} open`,
      lines: overdue > 0 ? [`${overdue} overdue`] : [],
      links: [{ label: 'Open projects', href: '/projects' }],
    };
  }
}

@Injectable()
export class TimesheetsTileProvider implements MyWorkProvider {
  readonly key = 'timesheets' as const;

  constructor(@Inject(DB) private readonly db: Db) {}

  async summaryFor(principal: Principal, _employeeId: string | null): Promise<MyWorkTile | null> {
    if (!can(principal, 'timesheet.read').allowed) return null;
    const { scope, actor } = requestTx();
    const today = kathmanduDateString(new Date());
    const from = weekStartOf(today);
    const t = timesheetEntries;
    const [row] = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await tx
          .select({
            hours: sql<string>`coalesce(sum(${t.hours}) filter (where ${t.workDate} between ${from} and ${today} and ${t.status} <> 'rejected'), 0)::text`,
            drafts: sql<number>`count(*) filter (where ${t.status} = 'draft')`.mapWith(Number),
            returned: sql<number>`count(*) filter (where ${t.status} = 'returned')`.mapWith(Number),
          })
          .from(t)
          .where(scoped(scope).where(t, eq(t.userId, principal.userId))),
      READ_ONLY,
    );
    const drafts = row?.drafts ?? 0;
    const returned = row?.returned ?? 0;
    const lines: string[] = [];
    if (drafts > 0) lines.push(`${drafts} not submitted`);
    if (returned > 0) lines.push(`${returned} returned to you`);
    return {
      key: 'timesheets',
      title: 'Timesheets',
      headline: `${trimHours(row?.hours ?? '0')} hours this week`,
      lines,
      links: [{ label: 'Open timesheets', href: '/timesheets' }],
    };
  }
}
