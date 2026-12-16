// Document owner policies for tax proofs (P7 unit F21). A filing proof belongs to its return (`tax_return`); a
// payment proof belongs to the legal entity (`tax_payment`, owner id = organization id) because the payout does
// not exist yet when the proof is uploaded. Serves the NFR "deny by default".
import type { Permission, TaxReturnStatus } from '@bos/contracts';
import { taxReturns } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { TAX_PAYMENT_OWNER_TYPE } from './tax-authority-payee.handler';

export const TAX_RETURN_OWNER_TYPE = 'tax_return';
export type TaxReturnHeadLoader = (
  scope: TxScope,
  taxReturnId: string,
  tx?: DbTransaction,
) => Promise<{ status: TaxReturnStatus; tenantId: string; organizationId: string } | undefined>;

export class TaxReturnDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = TAX_RETURN_OWNER_TYPE;
  readonly uploadPermission: Permission = 'tax.return.file';
  readonly readPermission: Permission = 'tax.register.read';
  constructor(private readonly load: TaxReturnHeadLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    return head === undefined
      ? null
      : { tenantId: head.tenantId, organizationId: head.organizationId, sodUserIds: [] };
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(scope, ownerId, tx);
    return head !== undefined && (head.status === 'draft' || head.status === 'prepared');
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

export class TaxPaymentDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = TAX_PAYMENT_OWNER_TYPE;
  readonly uploadPermission: Permission = 'tax.return.file';
  readonly readPermission: Permission = 'tax.register.read';

  resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    if (ownerId !== scope.organizationId) return Promise.resolve(null);
    return Promise.resolve({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      sodUserIds: [],
    });
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/**
 * The return head in this tenant and acting entity (R-55). With a tx, reads on it under FOR SHARE. Without one
 * (documents calls `resource` with no transaction, also from the worker), opens its own READ_ONLY system-actor
 * transaction on the tenant-scoped table; never on bare db and never FOR SHARE in the no-tx form.
 */
export function drizzleTaxReturnHeadLoader(db: Db): TaxReturnHeadLoader {
  const select = (on: Db | DbTransaction, scope: TxScope, taxReturnId: string) =>
    on
      .select({
        status: taxReturns.status,
        tenantId: taxReturns.tenantId,
        organizationId: taxReturns.organizationId,
      })
      .from(taxReturns)
      .where(
        and(
          eq(taxReturns.tenantId, scope.tenantId),
          eq(taxReturns.organizationId, scope.organizationId),
          eq(taxReturns.id, taxReturnId),
        ),
      )
      .limit(1);
  return async (scope, taxReturnId, tx) => {
    if (tx !== undefined) {
      const [found] = await select(tx, scope, taxReturnId).for('share');
      return found;
    }
    const [found] = await withTx(
      db,
      scope,
      systemActor('tax-return-proof-read'),
      async (t) => await select(t, scope, taxReturnId),
      READ_ONLY,
    );
    return found;
  };
}
