import { RoleKeySchema, type RoleKey } from '@bos/contracts';
import { employees, rolePermissions, scoped, travelAdvances } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, eq, lt } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { shiftDay } from '../../../platform/settings/money.service';
import type { PeopleDailyStep } from '../../employees/people-daily.service';
import { displayNameOf } from '../../employees/employees.rules';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { outstandingByAdvance } from './advances.balances';
import { overdueNoticeDue, SETTLEMENT_DUE_NOTICE_DAYS } from './travel-advances.rules';

@Injectable()
export class AdvancesDailySteps {
  constructor(
    private readonly notify: NotifyService,
    private readonly reporting: ReportingLineService,
  ) {}

  settlementDue(): PeopleDailyStep {
    return {
      key: 'advances.settlement_due',
      order: 70,
      run: (tx, scope, day) => this.runSettlementDue(tx, scope, day),
    };
  }

  overdue(): PeopleDailyStep {
    return {
      key: 'advances.overdue',
      order: 80,
      run: (tx, scope, day) => this.runOverdue(tx, scope, day),
    };
  }

  private async runSettlementDue(tx: DbTransaction, scope: TxScope, day: string): Promise<number> {
    const dueDate = shiftDay(day, SETTLEMENT_DUE_NOTICE_DAYS);
    const rows = await tx
      .select({ advance: travelAdvances, userId: employees.userId })
      .from(travelAdvances)
      .innerJoin(
        employees,
        and(
          eq(employees.id, travelAdvances.employeeId),
          eq(employees.tenantId, travelAdvances.tenantId),
          eq(employees.organizationId, travelAdvances.organizationId),
        ),
      )
      .where(
        scoped(scope).where(
          travelAdvances,
          and(
            eq(travelAdvances.status, 'disbursed'),
            eq(travelAdvances.settlementDueDate, dueDate),
          ),
        ),
      );
    const balances = await outstandingByAdvance(tx, scope, {
      advanceIds: rows.map(({ advance }) => advance.id),
    });
    let notified = 0;
    for (const { advance, userId } of rows) {
      const outstanding = balances.get(advance.id);
      if (userId === null || outstanding === undefined || !new Dec(outstanding).gt(0)) continue;
      const link = `/expenses/advances/${advance.id}`;
      await this.notify.notifyUser(tx, {
        userId,
        title: 'Settle your travel advance',
        body: `Travel advance ${advance.number} is due to be settled on ${dueDate}.`,
        link,
        email: {
          template: 'people.advance.settlement_due',
          vars: { documentNumber: advance.number, linkPath: link },
        },
        dedupeKey: `people.advance.settlement_due:${advance.id}`,
      });
      notified += 1;
    }
    return notified;
  }

  private async runOverdue(tx: DbTransaction, scope: TxScope, day: string): Promise<number> {
    const rows = await tx
      .select({
        advance: travelAdvances,
        userId: employees.userId,
        legalName: employees.legalName,
        preferredName: employees.preferredName,
      })
      .from(travelAdvances)
      .innerJoin(
        employees,
        and(
          eq(employees.id, travelAdvances.employeeId),
          eq(employees.tenantId, travelAdvances.tenantId),
          eq(employees.organizationId, travelAdvances.organizationId),
        ),
      )
      .where(
        scoped(scope).where(
          travelAdvances,
          and(eq(travelAdvances.status, 'disbursed'), lt(travelAdvances.settlementDueDate, day)),
        ),
      );
    const balances = await outstandingByAdvance(tx, scope, {
      advanceIds: rows.map(({ advance }) => advance.id),
    });
    const roleRows = await tx
      .selectDistinct({ roleKey: rolePermissions.roleKey })
      .from(rolePermissions)
      .where(
        and(
          eq(rolePermissions.tenantId, scope.tenantId),
          eq(rolePermissions.permission, 'expense.advance.recover'),
        ),
      );
    const roles = new Set<RoleKey>(['finance', 'founder']);
    for (const { roleKey } of roleRows) {
      const parsed = RoleKeySchema.safeParse(roleKey);
      if (parsed.success) roles.add(parsed.data);
    }
    let notified = 0;
    for (const { advance, userId, legalName, preferredName } of rows) {
      const outstanding = balances.get(advance.id);
      if (
        outstanding === undefined ||
        !new Dec(outstanding).gt(0) ||
        advance.settlementDueDate === null ||
        !overdueNoticeDue(advance.settlementDueDate, day)
      )
        continue;
      const name = displayNameOf({ legalName, preferredName });
      const link = `/expenses/advances/${advance.id}`;
      const notice = {
        title: 'Travel advance overdue',
        body: `${name}'s travel advance ${advance.number} was due on ${advance.settlementDueDate} and is not settled.`,
        link,
        email: {
          template: 'people.advance.overdue' as const,
          vars: {
            employeeName: name,
            documentNumber: advance.number,
            linkPath: link,
          },
        },
      };
      let sent = false;
      if (userId !== null) {
        await this.notify.notifyUser(tx, {
          ...notice,
          userId,
          dedupeKey: `people.advance.overdue:${advance.id}:${day}:employee`,
        });
        sent = true;
      }
      const manager = await this.reporting.lineManagerFor(tx, scope, advance.employeeId, day);
      if (manager.userId !== null && manager.userId !== userId) {
        await this.notify.notifyUser(tx, {
          ...notice,
          userId: manager.userId,
          dedupeKey: `people.advance.overdue:${advance.id}:${day}:manager`,
        });
        sent = true;
      }
      for (const role of roles) {
        await this.notify.notifyRole(tx, role, {
          ...notice,
          dedupeKey: `people.advance.overdue:${advance.id}:${day}:${role}`,
        });
        sent = true;
      }
      if (sent) notified += 1;
    }
    return notified;
  }
}
