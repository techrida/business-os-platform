import type { ApprovalContext } from '@bos/contracts';
import { employees, scoped, travelAdvances } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { displayNameOf } from '../../employees/employees.rules';
import { fact, hrefFor } from '../../approvals/context';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { TRAVEL_ADVANCE_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import { advanceStatusInvalid } from './travel-advances.rules';
import { AdvancesService } from './travel-advances.service';

@Injectable()
export class TravelAdvanceSubject implements ApprovalSubject {
  readonly documentType = TRAVEL_ADVANCE_DOCUMENT_TYPE;

  constructor(private readonly advances: AdvancesService) {}

  async onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const head = await this.advances.loadHead(tx, scope, documentId, 'update');
    if (head === null || head.row.status !== 'submitted') throw advanceStatusInvalid();
    const now = new Date();
    const [updated] = await tx
      .update(travelAdvances)
      .set({
        status: outcome,
        ...(outcome === 'approved' ? { approvedAt: now } : {}),
        version: sql`${travelAdvances.version} + 1`,
        updatedAt: now,
      })
      .where(scoped(scope).where(travelAdvances, eq(travelAdvances.id, documentId)))
      .returning();
    if (outcome === 'approved' && updated !== undefined)
      await this.advances.openHandoff(
        tx,
        scope,
        updated,
        'advance_disbursement',
        updated.amountNpr,
      );
  }

  link(_tx: DbTransaction, documentId: string): Promise<string | undefined> {
    return Promise.resolve(`/expenses/advances/${documentId}`);
  }

  async context(
    q: Db,
    scope: TxScope,
    request: { documentId: string; snapshot: unknown },
    viewer: Principal,
  ): Promise<ApprovalContext | null> {
    const [head] = await q
      .select({ row: travelAdvances, employee: employees })
      .from(travelAdvances)
      .innerJoin(
        employees,
        and(
          eq(employees.id, travelAdvances.employeeId),
          eq(employees.tenantId, travelAdvances.tenantId),
          eq(employees.organizationId, travelAdvances.organizationId),
        ),
      )
      .where(scoped(scope).where(travelAdvances, eq(travelAdvances.id, request.documentId)));
    if (head === undefined) return null;
    const owner = { ...scope, ownerUserId: head.employee.userId };
    return {
      title: `Travel advance ${head.row.number}`,
      fields: [
        ...fact.text('employee', 'Employee', displayNameOf(head.employee)),
        ...fact.text('purpose', 'Purpose', head.row.purpose),
        ...fact.text('destination', 'Destination', head.row.destination),
        ...fact.date('tripStart', 'Trip starts', head.row.tripStart),
        ...fact.date('tripEnd', 'Trip ends', head.row.tripEnd),
        ...fact.money('amount', 'Requested amount', head.row.amount, head.row.currency.trim()),
        ...fact.money('amountNpr', 'Amount (NPR)', head.row.amountNpr, 'NPR'),
        ...fact.status(head.row.status),
      ],
      documents: [],
      href: hrefFor(viewer, `/expenses/advances/${head.row.id}`, 'expense.read', owner),
    };
  }
}
