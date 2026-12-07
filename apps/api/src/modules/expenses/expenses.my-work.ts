import { expenseClaims, scoped } from '@bos/db';
import { and, count, eq, inArray } from 'drizzle-orm';
import { can } from '../../platform/authz/can';
import { withTx, READ_ONLY } from '../../platform/db/tx';
// The "Expenses" tile of My work (P7 unit H14): the caller's own claims still to finish and those submitted.
import { Inject, Injectable } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { ExpensesCaller } from './expenses.caller';

@Injectable()
export class ExpensesTileProvider implements MyWorkProvider {
  readonly key = 'expenses' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ExpensesCaller,
  ) {}

  async summaryFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile | null> {
    if (!employeeId || !can(principal, 'expense.claim').allowed) return null;
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select({ status: expenseClaims.status, count: count() })
          .from(expenseClaims)
          .where(
            scoped(scope).where(
              expenseClaims,
              and(
                eq(expenseClaims.employeeId, employeeId),
                inArray(expenseClaims.status, ['draft', 'returned', 'submitted']),
              ),
            ),
          )
          .groupBy(expenseClaims.status);
        const n = (status: string) => rows.find((r) => r.status === status)?.count ?? 0;
        const draft = n('draft'),
          returned = n('returned'),
          submitted = n('submitted');
        return {
          key: 'expenses',
          title: 'Expenses',
          headline:
            draft + returned + submitted === 0
              ? null
              : `${draft + returned} to finish, ${submitted} submitted`,
          lines:
            returned > 0
              ? [
                  returned === 1
                    ? '1 claim was returned to you'
                    : `${returned} claims were returned to you`,
                ]
              : [],
          links: [
            { label: 'New expense', href: '/expenses/claims/new' },
            { label: 'My claims', href: '/expenses' },
          ],
        };
      },
      READ_ONLY,
    );
  }
}
