// Document owner policy of bank statement files (P7 unit F18): the owner id is the bank account id.
import { randomUUID } from 'node:crypto';

import { BANK_STATEMENT_MAX_BYTES, type Permission } from '@bos/contracts';
import { companyBankAccounts } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import { can, type ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { currentPrincipal } from '../../../platform/tenancy/request-context';
import { BANK_STATEMENT_OWNER_TYPE } from './bank-statement.constants';

export interface BankAccountHead {
  tenantId: string;
  organizationId: string;
  status: string;
  isPayrollAccount: boolean;
}

export type BankAccountHeadLoader = (
  scope: TxScope,
  bankAccountId: string,
  tx?: DbTransaction,
) => Promise<BankAccountHead | undefined>;

export class BankStatementDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = BANK_STATEMENT_OWNER_TYPE;
  readonly uploadPermission: Permission = 'bank.statement.import';
  readonly readPermission: Permission = 'bank.read';
  readonly allowedMime = ['text/csv'] as const;
  readonly maxBytes = BANK_STATEMENT_MAX_BYTES;

  constructor(private readonly load: BankAccountHeadLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    if (head === undefined) return null;
    const principal = currentPrincipal();
    if (
      head.isPayrollAccount &&
      principal !== undefined &&
      !can(principal, 'payroll.payout.read').allowed
    ) {
      return null;
    }
    return { tenantId: head.tenantId, organizationId: head.organizationId, sodUserIds: [] };
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(scope, ownerId, tx);
    return head !== undefined && head.status === 'active';
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

export function drizzleBankAccountHeadLoader(db: Db): BankAccountHeadLoader {
  const select = (on: DbTransaction, scope: TxScope, bankAccountId: string) =>
    on
      .select({
        tenantId: companyBankAccounts.tenantId,
        organizationId: companyBankAccounts.organizationId,
        status: companyBankAccounts.status,
        isPayrollAccount: companyBankAccounts.isPayrollAccount,
      })
      .from(companyBankAccounts)
      .where(
        and(
          eq(companyBankAccounts.tenantId, scope.tenantId),
          eq(companyBankAccounts.organizationId, scope.organizationId),
          eq(companyBankAccounts.id, bankAccountId),
        ),
      )
      .limit(1);

  return async (scope, bankAccountId, tx) => {
    const [found] =
      tx !== undefined
        ? await select(tx, scope, bankAccountId).for('share')
        : await withTx(
            db,
            scope,
            {
              kind: 'system',
              id: 'system:bank-statement-read',
              correlationId: `sys-${randomUUID()}`,
            },
            async (t) => await select(t, scope, bankAccountId),
            READ_ONLY,
          );
    return found;
  };
}
