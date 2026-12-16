import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import { employees, expensePaymentHandoffs } from '@bos/db';
import { and, count, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';

export const EMPLOYEE_PAYOUT_OWNER_TYPE = 'employee_payout';

export type EmployeeOpenHandoffLoader = (
  scope: TxScope,
  employeeId: string,
  tx?: DbTransaction,
) => Promise<{ tenantId: string; organizationId: string; openCount: number } | undefined>;

export class EmployeePayoutDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = EMPLOYEE_PAYOUT_OWNER_TYPE;
  readonly uploadPermission: Permission = 'payables.payout.record';
  readonly readPermission: Permission = 'expense.read';

  constructor(private readonly load: EmployeeOpenHandoffLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    return head === undefined
      ? null
      : { tenantId: head.tenantId, organizationId: head.organizationId, sodUserIds: [] };
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(scope, ownerId, tx);
    return head !== undefined && head.openCount > 0;
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

export function drizzleEmployeeOpenHandoffLoader(db: Db): EmployeeOpenHandoffLoader {
  const employee = (on: Db | DbTransaction, scope: TxScope, employeeId: string) =>
    on
      .select({
        tenantId: employees.tenantId,
        organizationId: employees.organizationId,
      })
      .from(employees)
      .where(
        and(
          eq(employees.tenantId, scope.tenantId),
          eq(employees.organizationId, scope.organizationId),
          eq(employees.id, employeeId),
        ),
      )
      .limit(1);
  const openHandoffs = (on: Db | DbTransaction, scope: TxScope, employeeId: string) =>
    on
      .select({ count: count() })
      .from(expensePaymentHandoffs)
      .where(
        and(
          eq(expensePaymentHandoffs.tenantId, scope.tenantId),
          eq(expensePaymentHandoffs.organizationId, scope.organizationId),
          eq(expensePaymentHandoffs.employeeId, employeeId),
          eq(expensePaymentHandoffs.status, 'open'),
        ),
      );
  const load = async (on: Db | DbTransaction, scope: TxScope, employeeId: string) => {
    const [head] = await employee(on, scope, employeeId);
    if (head === undefined) return undefined;
    const [open] = await openHandoffs(on, scope, employeeId);
    return {
      ...head,
      openCount: open?.count ?? 0,
    };
  };

  return async (scope, employeeId, tx) => {
    if (tx !== undefined) return load(tx, scope, employeeId);
    return withTx(
      db,
      scope,
      {
        kind: 'system',
        id: 'system:employee-payout-read',
        correlationId: `sys-${randomUUID()}`,
      },
      async (t) => await load(t, scope, employeeId),
      READ_ONLY,
    );
  };
}
