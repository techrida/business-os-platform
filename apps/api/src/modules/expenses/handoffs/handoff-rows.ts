import type { ExpenseHandoffDto } from '@bos/contracts';
import { employees, expenseClaims, expensePaymentHandoffs, scoped } from '@bos/db';
import { and, count, desc, eq, inArray } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { displayNameOf } from '../../employees/employees.rules';

export type HandoffRow = typeof expensePaymentHandoffs.$inferSelect;

export interface HandoffWithNames {
  row: HandoffRow;
  employeeName: string;
  employee: { id: string; employeeNo: string; displayName: string; userId: string | null };
  sourceNumber: string;
}

/** Handoffs with the employee's name and the source's number, in scope. */
export async function readHandoffs(
  tx: DbTransaction,
  scope: TxScope,
  where: {
    ids?: readonly string[];
    status?: readonly string[];
    kind?: readonly string[];
    employeeId?: string;
    sourceIds?: readonly string[];
  },
  page?: { limit: number; offset: number },
): Promise<{ rows: HandoffWithNames[]; total: number }> {
  const filters = [
    where.ids?.length ? inArray(expensePaymentHandoffs.id, [...where.ids]) : undefined,
    where.status?.length
      ? inArray(expensePaymentHandoffs.status, [...where.status] as typeof expensePaymentHandoffs.status.enumValues)
      : undefined,
    where.kind?.length
      ? inArray(expensePaymentHandoffs.kind, [...where.kind] as typeof expensePaymentHandoffs.kind.enumValues)
      : undefined,
    where.employeeId ? eq(expensePaymentHandoffs.employeeId, where.employeeId) : undefined,
    where.sourceIds?.length
      ? inArray(expensePaymentHandoffs.sourceId, [...where.sourceIds])
      : undefined,
  ];
  const condition = scoped(scope).where(expensePaymentHandoffs, and(...filters));
  const base = tx
    .select({ row: expensePaymentHandoffs, employee: employees, sourceNumber: expenseClaims.number })
    .from(expensePaymentHandoffs)
    .innerJoin(
      employees,
      and(
        eq(employees.id, expensePaymentHandoffs.employeeId),
        eq(employees.tenantId, expensePaymentHandoffs.tenantId),
        eq(employees.organizationId, expensePaymentHandoffs.organizationId),
      ),
    )
    .leftJoin(
      expenseClaims,
      and(
        eq(expenseClaims.id, expensePaymentHandoffs.sourceId),
        eq(expenseClaims.tenantId, expensePaymentHandoffs.tenantId),
        eq(expenseClaims.organizationId, expensePaymentHandoffs.organizationId),
        eq(expensePaymentHandoffs.sourceType, 'expense_claim'),
      ),
    )
    .where(condition);
  const ordered = base.orderBy(desc(expensePaymentHandoffs.createdAt), desc(expensePaymentHandoffs.id));
  const query = page === undefined ? ordered : ordered.limit(page.limit).offset(page.offset);
  const [rows, total] = await Promise.all([
    query,
    tx.select({ total: count() }).from(expensePaymentHandoffs).where(condition),
  ]);
  return {
    rows: rows.map(({ row, employee, sourceNumber }) => {
      const employeeRef = {
        id: employee.id,
        employeeNo: employee.employeeNo,
        displayName: displayNameOf(employee),
        userId: employee.userId,
      };
      return {
        row,
        employeeName: employeeRef.displayName,
        employee: employeeRef,
        sourceNumber: sourceNumber ?? '',
      };
    }),
    total: total[0]?.total ?? 0,
  };
}

export interface PayoutHandoff {
  id: string;
  kind: 'expense_reimbursement' | 'advance_disbursement' | 'advance_refund_due' | 'advance_payroll_recovery';
  sourceType: 'expense_claim' | 'travel_advance';
  sourceId: string;
  sourceNumber: string;
  employeeId: string;
  employeeName: string;
  direction: 'pay_employee' | 'collect_from_employee';
  amountNpr: string;
  status: 'open' | 'picked' | 'done' | 'cancelled';
  financeRefId: string | null;
  version: number;
}

export function toPayoutHandoff(handoff: HandoffWithNames): PayoutHandoff {
  const { row } = handoff;
  return {
    id: row.id,
    kind: row.kind as PayoutHandoff['kind'],
    sourceType: row.sourceType as PayoutHandoff['sourceType'],
    sourceId: row.sourceId,
    sourceNumber: handoff.sourceNumber,
    employeeId: row.employeeId,
    employeeName: handoff.employeeName,
    direction: row.direction as PayoutHandoff['direction'],
    amountNpr: row.amountNpr,
    status: row.status as PayoutHandoff['status'],
    financeRefId: row.financeRefId,
    version: row.version,
  };
}

export function toHandoffDto(handoff: HandoffWithNames): ExpenseHandoffDto {
  const { row } = handoff;
  return {
    id: row.id,
    kind: row.kind as ExpenseHandoffDto['kind'],
    sourceType: row.sourceType as ExpenseHandoffDto['sourceType'],
    sourceId: row.sourceId,
    employeeId: row.employeeId,
    direction: row.direction as ExpenseHandoffDto['direction'],
    amountNpr: row.amountNpr,
    status: row.status as ExpenseHandoffDto['status'],
    financeRefId: row.financeRefId,
    financeReference: row.financeReference,
    pickedAt: row.pickedAt?.toISOString() ?? null,
    doneAt: row.doneAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    reopenCount: row.reopenCount,
    reopenReason: row.reopenReason,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    employee: handoff.employee,
    sourceNumber: handoff.sourceNumber,
  };
}
