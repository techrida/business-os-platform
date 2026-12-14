// The "Leave" tile of My work (P7 unit H11): the caller's balance per active, non-private type in the leave year that
// covers today. Private types are left out: others may glance at the tile. H12 adds the "Request leave" link.
import { leaveTypes, leaveYears, scoped } from '@bos/db';
import { toHundredths } from '@bos/people-rules';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, eq, gte, lte, sql } from 'drizzle-orm';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { kathmanduDay } from '../invoices/invoice-support';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { LeaveBalancesService } from './leave-balances.service';
import { LEAVE_CLOCK } from './leave-config.service';
import { LeaveCaller } from './leave.caller';

@Injectable()
export class LeaveTileProvider implements MyWorkProvider {
  readonly key = 'leave' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly balances: LeaveBalancesService,
    @Optional()
    @Inject(LEAVE_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async summaryFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile | null> {
    if (employeeId === null || !can(principal, 'leave.read').allowed) return null;
    const { actor } = this.caller.current();
    const scope = { tenantId: principal.tenantId, organizationId: principal.organizationId };
    const today = kathmanduDay(this.clock());
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [year] = await tx
          .select({ id: leaveYears.id, label: leaveYears.label })
          .from(leaveYears)
          .where(
            scoped(scope).where(
              leaveYears,
              and(lte(leaveYears.startDate, today), gte(leaveYears.endDate, today)),
            ),
          )
          .limit(1);
        if (year === undefined) return null;
        const types = await tx
          .select({ id: leaveTypes.id, name: leaveTypes.name, sensitive: leaveTypes.sensitive })
          .from(leaveTypes)
          .where(scoped(scope).where(leaveTypes, eq(leaveTypes.status, 'active')))
          .orderBy(sql`lower(${leaveTypes.name})`);
        const lines: string[] = [];
        for (const type of types) {
          if (type.sensitive) continue;
          const balance = await this.balances.balanceOf(tx, scope, employeeId, type.id, year.id);
          if (toHundredths(balance) === 0) continue;
          lines.push(`${type.name}: ${balance} days`);
        }
        return {
          key: 'leave' as const,
          title: 'Leave',
          headline: lines.length === 0 ? null : `Leave year ${year.label}`,
          lines,
          links: can(principal, 'leave.request').allowed
            ? [{ label: 'Request leave', href: '/leave/new' }]
            : [],
        };
      },
      READ_ONLY,
    );
  }
}
