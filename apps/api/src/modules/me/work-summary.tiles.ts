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

  summaryFor(_principal: Principal, _employeeId: string | null): Promise<MyWorkTile | null> {
    throw new Error('not implemented');
  }
}

@Injectable()
export class TimesheetsTileProvider implements MyWorkProvider {
  readonly key = 'timesheets' as const;

  constructor(@Inject(DB) private readonly db: Db) {}

  summaryFor(_principal: Principal, _employeeId: string | null): Promise<MyWorkTile | null> {
    throw new Error('not implemented');
  }
}
