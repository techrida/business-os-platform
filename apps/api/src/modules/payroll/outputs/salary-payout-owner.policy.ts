import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import { payrollRuns, payouts, scoped } from '@bos/db';
import { and, count, eq } from 'drizzle-orm';

import { can, type ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { currentPrincipal } from '../../../platform/tenancy/request-context';
import { SALARY_PROOF_OWNER_TYPE } from './salary-payout.rules';

export interface SalaryPayoutHead {
  tenantId: string;
  organizationId: string;
  status: string;
  recordedCount: number;
}

export type SalaryPayoutHeadLoader = (
  scope: TxScope,
  runId: string,
  tx?: DbTransaction,
) => Promise<SalaryPayoutHead | undefined>;

export class SalaryPayoutDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = SALARY_PROOF_OWNER_TYPE;
  readonly uploadPermission: Permission = 'payables.payout.record';
  readonly readPermission: Permission = 'payroll.payout.read';

  constructor(private readonly load: SalaryPayoutHeadLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    if (head === undefined) return null;
    const principal = currentPrincipal();
    if (
      principal !== undefined &&
      !can(principal, 'payroll.payout.read').allowed
    ) {
      return null;
    }
    return { tenantId: head.tenantId, organizationId: head.organizationId, sodUserIds: [] };
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(scope, ownerId, tx);
    return head !== undefined && head.status === 'locked' && head.recordedCount > 0;
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

export function drizzleSalaryPayoutHeadLoader(db: Db): SalaryPayoutHeadLoader {
  const select = (on: DbTransaction, scope: TxScope, runId: string) =>
    on
      .select({
        status: payrollRuns.status,
        tenantId: payrollRuns.tenantId,
        organizationId: payrollRuns.organizationId,
      })
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.tenantId, scope.tenantId),
          eq(payrollRuns.organizationId, scope.organizationId),
          eq(payrollRuns.id, runId),
        ),
      )
      .limit(1);
  const recorded = (on: DbTransaction, scope: TxScope, runId: string) =>
    on
      .select({ count: count() })
      .from(payouts)
      .where(
        and(
          eq(payouts.tenantId, scope.tenantId),
          eq(payouts.organizationId, scope.organizationId),
          eq(payouts.payrollRunId, runId),
          eq(payouts.status, 'recorded'),
        ),
      );
  const load = async (on: DbTransaction, scope: TxScope, runId: string) => {
    const [head] = await select(on, scope, runId);
    if (head === undefined) return undefined;
    const [row] = await recorded(on, scope, runId);
    return { ...head, recordedCount: row?.count ?? 0 };
  };

  return async (scope, runId, tx) => {
    if (tx !== undefined) return load(tx, scope, runId);
    return withTx(
      db,
      scope,
      {
        kind: 'system',
        id: 'system:salary-payout-read',
        correlationId: `sys-${randomUUID()}`,
      },
      async (t) => await load(t, scope, runId),
      READ_ONLY,
    );
  };
}
