import type {
  ExpenseHandoffDto,
  ExpenseHandoffStatus,
  ListExpenseHandoffsQuery,
} from '@bos/contracts';
import { expensePaymentHandoffs, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, ne } from 'drizzle-orm';

import { forbidden } from '../expenses.rules';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, type TxScope, withTx } from '../../../platform/db/tx';
import { ExpensesCaller } from '../expenses.caller';
import type { ClaimRow } from '../expense-claims.service';
import { readHandoffs, toHandoffDto } from './handoff-rows';

@Injectable()
export class ExpenseHandoffsService {
  constructor(@Inject(DB) private readonly db: Db, private readonly caller: ExpensesCaller) {}

  list(query: ListExpenseHandoffsQuery): Promise<{ items: ExpenseHandoffDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    if (principal.grants.get('expense.read') !== 'all') throw forbidden('Forbidden');
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const result = await readHandoffs(
          tx,
          scope,
          {
            ...(query.status === undefined ? {} : { status: query.status }),
            ...(query.kind === undefined ? {} : { kind: query.kind }),
            ...(query.employeeId === undefined ? {} : { employeeId: query.employeeId }),
          },
          { limit: query.limit, offset: query.offset },
        );
        return { items: result.rows.map(toHandoffDto), total: result.total };
      },
      READ_ONLY,
    );
  }

  /** People's one write: the open reimbursement of a finally approved claim. A second call writes nothing. */
  async openForClaim(tx: DbTransaction, scope: TxScope, claim: ClaimRow): Promise<void> {
    await tx
      .insert(expensePaymentHandoffs)
      .values({
        ...scope,
        kind: 'expense_reimbursement',
        sourceType: 'expense_claim',
        sourceId: claim.id,
        employeeId: claim.employeeId,
        direction: 'pay_employee',
        amountNpr: claim.payableNpr,
      })
      .onConflictDoNothing();
  }

  /** The live handoff status of each claim id (absent = none). */
  async statusForClaims(
    tx: DbTransaction,
    scope: TxScope,
    claimIds: readonly string[],
  ): Promise<Map<string, ExpenseHandoffStatus>> {
    if (claimIds.length === 0) return new Map();
    const rows = await tx
      .select({ sourceId: expensePaymentHandoffs.sourceId, status: expensePaymentHandoffs.status })
      .from(expensePaymentHandoffs)
      .where(
        scoped(scope).where(
          expensePaymentHandoffs,
          and(
            eq(expensePaymentHandoffs.kind, 'expense_reimbursement'),
            inArray(expensePaymentHandoffs.sourceId, [...claimIds]),
            ne(expensePaymentHandoffs.status, 'cancelled'),
          ),
        ),
      );
    return new Map(rows.map((row) => [row.sourceId, row.status as ExpenseHandoffStatus]));
  }
}
