// The "My record" tile of the work summary (P7 unit H02): the caller's name and employee number, and a line when
// details are missing.
import { Inject, Injectable } from '@nestjs/common';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { withTx, type TxOptions } from '../../platform/db/tx';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { EmployeesCaller } from './employees.caller';
import { displayNameOf, employeeResource } from './employees.rules';
import { EmployeesService } from './employees.service';

/** A read: never writes an audited row, so it does not take the tenant's audit lock (tx.ts:30-37). */
const READ_TX: TxOptions = { audit: 'lazy' };

@Injectable()
export class EmployeeProfileTileProvider implements MyWorkProvider {
  readonly key = 'profile' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly employees: EmployeesService,
  ) {}

  async summaryFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile | null> {
    if (employeeId === null) return null;
    const { scope, actor } = this.caller.current();
    const row = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.employees.findRow(tx, scope, employeeId, false),
      READ_TX,
    );
    // Only the caller's own live record, and only when their read grant reaches it.
    if (
      row === null ||
      row.userId !== principal.userId ||
      row.status === 'exited' ||
      !can(principal, 'employee.read', employeeResource(row)).allowed
    )
      return null;
    const lines = [`Employee number ${row.employeeNo}`];
    if (!row.recordComplete) lines.push('Some details are missing');
    return {
      key: 'profile',
      title: 'My record',
      headline: displayNameOf(row),
      lines,
      links: [{ label: 'Open my record', href: '/me/profile' }],
    };
  }
}
