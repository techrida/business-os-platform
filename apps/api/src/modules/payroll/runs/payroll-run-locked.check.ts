// Close check payroll_run_locked (P7 unit F30): a period closes only with a locked non-trial regular run, unless
// the entity has no employees to pay.
import type { CloseCheckResult } from '@bos/contracts';
import { employees, payrollRuns, scoped } from '@bos/db';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { CloseCheckRegistry, type CloseCheck } from '../../gl/periods/close-check.registry';

@Injectable()
export class PayrollRunLockedCheck implements CloseCheck, OnModuleInit {
  readonly key = 'payroll_run_locked' as const;
  constructor(private readonly registry: CloseCheckRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(
    tx: DbTransaction,
    scope: TxScope,
    period: { id: string; startDate: string; endDate: string },
  ): Promise<CloseCheckResult> {
    const [locked] = await tx
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(
        scoped(scope).where(
          payrollRuns,
          and(
            eq(payrollRuns.fiscalPeriodId, period.id),
            eq(payrollRuns.kind, 'regular'),
            inArray(payrollRuns.status, ['locked', 'superseded']),
            eq(payrollRuns.isTrial, false),
          ),
        ),
      )
      .limit(1);
    if (locked !== undefined) {
      return { ok: true, blockers: 0, detail: 'Payroll run locked' };
    }
    const [person] = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(scoped(scope).where(employees, inArray(employees.status, ['active', 'suspended'])))
      .limit(1);
    if (person === undefined) {
      return { ok: true, blockers: 0, detail: 'No employees to pay' };
    }
    return {
      ok: false,
      blockers: 1,
      detail: 'No locked payroll run for this month',
      link: '/payroll/runs',
    };
  }
}
