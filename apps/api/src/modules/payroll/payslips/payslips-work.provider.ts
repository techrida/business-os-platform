// The "Payslips" tile of "My work" (P7 unit F31): the newest published payslip's month, never an amount, because
// the page may be on a shared screen. Registered by PayslipsModule.
import { fiscalPeriods, payrollRuns, payslips, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import type { MyWorkProvider, MyWorkTile } from '../../me/work-summary.ports';
import { MY_PAYSLIPS_PATH } from './payslips.constants';

@Injectable()
export class PayslipsWorkProvider implements MyWorkProvider {
  readonly key = 'payslips' as const;

  constructor(@Inject(DB) private readonly db: Db) {}

  async summaryFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile | null> {
    if (employeeId === null) return null;
    if (!can(principal, 'payroll.payslip.read').allowed) return null;
    const scope = {
      tenantId: principal.tenantId,
      organizationId: principal.organizationId,
    };
    const name = await withTx(
      this.db,
      scope,
      { kind: 'user', id: principal.userId, correlationId: 'payslips-work-tile' },
      async (tx) => {
        const [row] = await tx
          .select({ name: fiscalPeriods.name })
          .from(payslips)
          .innerJoin(
            payrollRuns,
            and(
              eq(payrollRuns.tenantId, payslips.tenantId),
              eq(payrollRuns.organizationId, payslips.organizationId),
              eq(payrollRuns.id, payslips.runId),
            ),
          )
          .innerJoin(
            fiscalPeriods,
            and(
              eq(fiscalPeriods.tenantId, payrollRuns.tenantId),
              eq(fiscalPeriods.organizationId, payrollRuns.organizationId),
              eq(fiscalPeriods.id, payrollRuns.fiscalPeriodId),
            ),
          )
          .where(
            scoped(scope).where(
              payslips,
              and(
                eq(payslips.employeeId, employeeId),
                eq(payslips.status, 'published'),
                eq(payrollRuns.status, 'locked'),
              ),
            ),
          )
          .orderBy(desc(fiscalPeriods.endDate))
          .limit(1);
        return row?.name ?? null;
      },
      READ_ONLY,
    );
    if (name === null) {
      return {
        key: 'payslips',
        title: 'Payslips',
        headline: null,
        lines: ['No payslips yet.'],
        links: [],
      };
    }
    return {
      key: 'payslips',
      title: 'Payslips',
      headline: `Latest: ${name}`,
      lines: [],
      links: [{ label: 'Open payslips', href: MY_PAYSLIPS_PATH }],
    };
  }
}
